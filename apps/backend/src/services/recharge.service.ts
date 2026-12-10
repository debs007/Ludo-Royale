import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { ServerEvents } from '@ludo/engine';
import { execute, pool, query, queryOne, withTransaction } from '../database/pool';
import { realtime } from '../sockets/realtime';
import { AppError, Errors } from '../utils/errors';
import { SYS, wallet } from '../wallet/wallet.service';
import { notifications } from './notification.service';
import { settings } from './settings.service';

/**
 * Coin recharge: the admin defines packs and a UPI ID; the player pays from their UPI app and submits the
 * UTR (UPI transaction reference); an admin checks it against the bank statement and approves, which
 * credits the coins exactly once. Nothing here talks to a payment gateway.
 */

interface PackRow extends RowDataPacket {
  id: number;
  coins: number;
  bonus_coins: number;
  price_inr: string;
  label: string | null;
  is_active: number;
  sort_order: number;
}

interface RequestRow extends RowDataPacket {
  id: number;
  user_id: number;
  pack_id: number | null;
  coins: number;
  bonus_coins: number;
  price_inr: string;
  upi_id: string;
  utr: string;
  status: 'pending' | 'approved' | 'rejected';
  admin_id: number | null;
  admin_note: string | null;
  transaction_id: number | null;
  created_at: Date;
  decided_at: Date | null;
}

export const packInput = z.object({
  coins: z.number().int().min(1).max(10_000_000),
  bonusCoins: z.number().int().min(0).max(10_000_000).default(0),
  priceInr: z.number().positive().max(1_000_000).multipleOf(0.01),
  label: z.string().trim().max(40).nullable().optional(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});
export type PackInput = z.infer<typeof packInput>;

/** UPI references are 12 digits; some apps show longer alphanumeric ids, so accept 10–22 letters/digits. */
export const utrSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{10,22}$/, 'Enter the 12-digit UTR / transaction ID from your UPI app'));

const publicPack = (p: PackRow) => ({
  id: p.id,
  coins: p.coins,
  bonusCoins: p.bonus_coins,
  totalCoins: p.coins + p.bonus_coins,
  priceInr: Number(p.price_inr),
  label: p.label,
});

const publicRequest = (r: RequestRow) => ({
  id: r.id,
  coins: r.coins,
  bonusCoins: r.bonus_coins,
  totalCoins: r.coins + r.bonus_coins,
  priceInr: Number(r.price_inr),
  utr: r.utr,
  status: r.status,
  note: r.status === 'rejected' ? r.admin_note : null,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
});

export const recharge = {
  // ── player ──────────────────────────────────────────────────────────────────────────────────────

  /** What the recharge screen needs: packs, where to pay, and the player's recent requests. */
  async options(userId: number) {
    const [enabled, upiId, payeeName, instructions] = await Promise.all([
      settings.get('recharge.enabled'),
      settings.get('recharge.upi_id'),
      settings.get('recharge.payee_name'),
      settings.get('recharge.instructions'),
    ]);
    const available = enabled && Boolean(upiId);
    const packs = available
      ? await query<PackRow>(pool, 'SELECT * FROM recharge_packs WHERE is_active = 1 AND deleted_at IS NULL ORDER BY sort_order, price_inr')
      : [];
    return {
      enabled: available,
      upiId: available ? upiId : null,
      payeeName: available ? payeeName || null : null,
      instructions,
      packs: packs.map(publicPack),
      requests: await this.myRequests(userId),
    };
  },

  async myRequests(userId: number, limit = 20) {
    const rows = await query<RequestRow>(pool, 'SELECT * FROM recharge_requests WHERE user_id = ? ORDER BY id DESC LIMIT ?', [userId, limit]);
    return rows.map(publicRequest);
  },

  /** The player says they paid for a pack; the UTR is what the admin checks against the bank statement. */
  async submit(userId: number, packId: number, utr: string) {
    const [enabled, upiId, maxPending] = await Promise.all([
      settings.get('recharge.enabled'),
      settings.get('recharge.upi_id'),
      settings.get('recharge.max_pending_per_user'),
    ]);
    if (!enabled || !upiId) throw new AppError('RECHARGE_UNAVAILABLE', 'Recharge is not available right now', 409);
    const id = await withTransaction(async (conn) => {
      // Serialise this player's submissions so the pending-limit check can't be raced.
      await query(conn, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
      const pack = await queryOne<PackRow>(conn, 'SELECT * FROM recharge_packs WHERE id = ? AND is_active = 1 AND deleted_at IS NULL', [packId]);
      if (!pack) throw new AppError('PACK_UNAVAILABLE', 'This pack is no longer available', 409);
      const pending = await queryOne<RowDataPacket & { n: number }>(conn, "SELECT COUNT(*) n FROM recharge_requests WHERE user_id = ? AND status = 'pending'", [userId]);
      if (Number(pending?.n) >= maxPending) {
        throw new AppError('TOO_MANY_PENDING', `You already have ${maxPending} recharges waiting for review`, 429);
      }
      try {
        const r = await execute(
          conn,
          'INSERT INTO recharge_requests (user_id, pack_id, coins, bonus_coins, price_inr, upi_id, utr) VALUES (?,?,?,?,?,?,?)',
          [userId, pack.id, pack.coins, pack.bonus_coins, pack.price_inr, upiId, utr],
        );
        return r.insertId;
      } catch (err) {
        if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
          throw new AppError('UTR_ALREADY_USED', 'This UTR has already been submitted', 409);
        }
        throw err;
      }
    });
    const row = await queryOne<RequestRow>(pool, 'SELECT * FROM recharge_requests WHERE id = ?', [id]);
    return publicRequest(row!);
  },

  // ── admin ───────────────────────────────────────────────────────────────────────────────────────

  async listPacks() {
    const rows = await query<PackRow>(pool, 'SELECT * FROM recharge_packs WHERE deleted_at IS NULL ORDER BY sort_order, price_inr');
    return rows.map((p) => ({ ...publicPack(p), isActive: Boolean(p.is_active), sortOrder: p.sort_order }));
  },

  async createPack(input: PackInput) {
    const r = await execute(pool, 'INSERT INTO recharge_packs (coins, bonus_coins, price_inr, label, is_active, sort_order) VALUES (?,?,?,?,?,?)', [
      input.coins, input.bonusCoins, input.priceInr, input.label || null, input.isActive ? 1 : 0, input.sortOrder,
    ]);
    return r.insertId;
  },

  async updatePack(id: number, input: PackInput) {
    const r = await execute(pool, 'UPDATE recharge_packs SET coins=?, bonus_coins=?, price_inr=?, label=?, is_active=?, sort_order=? WHERE id = ? AND deleted_at IS NULL', [
      input.coins, input.bonusCoins, input.priceInr, input.label || null, input.isActive ? 1 : 0, input.sortOrder, id,
    ]);
    if (!r.affectedRows) throw Errors.notFound('Recharge pack');
  },

  async removePack(id: number) {
    await execute(pool, 'UPDATE recharge_packs SET deleted_at = UTC_TIMESTAMP(3), is_active = 0 WHERE id = ?', [id]);
  },

  async listRequests(opts: { status?: 'pending' | 'approved' | 'rejected'; search?: string; page: number; pageSize: number }) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.status) {
      where.push('r.status = ?');
      args.push(opts.status);
    }
    if (opts.search) {
      where.push('(r.utr LIKE ? OR u.user_code = ? OR u.email LIKE ? OR up.display_name LIKE ?)');
      const s = opts.search.trim();
      args.push(`%${s.toUpperCase()}%`, s, `%${s}%`, `%${s}%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const items = await query(
      pool,
      `SELECT r.*, u.user_code, u.email, up.display_name, a.name admin_name
       FROM recharge_requests r JOIN users u ON u.id = r.user_id LEFT JOIN user_profiles up ON up.user_id = r.user_id
       LEFT JOIN admin_users a ON a.id = r.admin_id
       ${w} ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT ? OFFSET ?`,
      [...args, opts.pageSize, (opts.page - 1) * opts.pageSize],
    );
    const total = await queryOne<RowDataPacket & { n: number }>(
      pool,
      `SELECT COUNT(*) n FROM recharge_requests r JOIN users u ON u.id = r.user_id LEFT JOIN user_profiles up ON up.user_id = r.user_id ${w}`,
      args,
    );
    const pending = await queryOne<RowDataPacket & { n: number }>(pool, "SELECT COUNT(*) n FROM recharge_requests WHERE status = 'pending'");
    return { items, total: Number(total?.n ?? 0), pendingCount: Number(pending?.n ?? 0) };
  },

  /** Approve credits the coins exactly once (row lock + ledger reference); reject only records the reason. */
  async decide(adminId: number, requestId: number, decision: 'approve' | 'reject', note?: string | null) {
    const out = await withTransaction(async (conn) => {
      const r = await queryOne<RequestRow>(conn, 'SELECT * FROM recharge_requests WHERE id = ? FOR UPDATE', [requestId]);
      if (!r) throw Errors.notFound('Recharge request');
      if (r.status !== 'pending') throw new AppError('ALREADY_DECIDED', `This request was already ${r.status}`, 409);
      if (decision === 'reject') {
        await execute(conn, "UPDATE recharge_requests SET status = 'rejected', admin_id = ?, admin_note = ?, decided_at = UTC_TIMESTAMP(3) WHERE id = ?", [
          adminId, note || null, requestId,
        ]);
        return { request: r, transactionId: null as number | null };
      }
      const total = r.coins + r.bonus_coins;
      const tx = await wallet.credit(conn, {
        userId: r.user_id, type: 'recharge', amount: total, referenceType: 'recharge_request', referenceId: String(r.id), source: SYS.recharge,
        description: `Recharge · ₹${Number(r.price_inr).toLocaleString('en-IN')} · UTR ${r.utr}`, actor: { type: 'admin', id: adminId },
      });
      await execute(
        conn,
        "UPDATE recharge_requests SET status = 'approved', admin_id = ?, admin_note = ?, transaction_id = ?, decided_at = UTC_TIMESTAMP(3) WHERE id = ?",
        [adminId, note || null, tx.transactionId, requestId],
      );
      return { request: r, transactionId: tx.transactionId };
    });
    const r = out.request;
    const total = r.coins + r.bonus_coins;
    if (decision === 'approve') {
      realtime.toUser(r.user_id, ServerEvents.WalletUpdated, await wallet.get(pool, r.user_id));
      await notifications.send(r.user_id, {
        type: 'reward', title: `+${total.toLocaleString('en-IN')} coins added`, body: `Your ₹${Number(r.price_inr).toLocaleString('en-IN')} recharge was approved.`,
        data: { rechargeId: r.id }, dedupeKey: `recharge:${r.id}`, push: true,
      });
    } else {
      await notifications.send(r.user_id, {
        type: 'system', title: 'Recharge not approved', body: note ? note : `We couldn't verify the payment for UTR ${r.utr}. Contact support if you were charged.`,
        data: { rechargeId: r.id }, dedupeKey: `recharge:${r.id}`, push: true,
      });
    }
    return { id: r.id, status: decision === 'approve' ? 'approved' : 'rejected', transactionId: out.transactionId, userId: r.user_id, coins: total };
  },
};
