import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { RowDataPacket } from 'mysql2/promise';
import { ServerEvents } from '@ludo/engine';
import { env } from '../config/env';
import { execute, pool, query, queryOne, withTransaction } from '../database/pool';
import { keys, redis } from '../redis/client';
import { realtime } from '../sockets/realtime';
import { AppError, Errors } from '../utils/errors';
import { uuid } from '../utils/crypto';
import { SYS, wallet } from '../wallet/wallet.service';
import { notifications } from './notification.service';

export const PERMISSIONS = {
  'dashboard.view': 'View dashboard and statistics',
  'users.view': 'View players',
  'users.manage': 'Edit, suspend and ban players',
  'wallet.adjust': 'Adjust player points',
  'recharge.manage': 'Review coin recharges and manage recharge packs',
  'bots.view': 'View bots',
  'bots.manage': 'Create, edit, import and delete bots',
  'categories.manage': 'Manage classic match categories',
  'matches.view': 'View matches and event logs',
  'matches.manage': 'Cancel matches',
  'tournaments.view': 'View tournaments',
  'tournaments.manage': 'Create, edit and cancel tournaments',
  'content.manage': 'Manage banners and announcements',
  'settings.manage': 'Change game configuration',
  'reports.view': 'View reports',
  'audit.view': 'View audit logs',
  'admins.manage': 'Manage admin users and roles',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export interface AdminClaims {
  sub: string;
  sid: string;
  typ: 'admin';
}

export interface AdminContext {
  adminId: number;
  sessionId: string;
  name: string;
  email: string;
  role: string;
  permissions: Set<string>;
}

export async function audit(
  ctx: { adminId: number | null; ip?: string; userAgent?: string },
  action: string,
  entity: { type?: string; id?: string | number | null },
  data: { before?: unknown; after?: unknown; reason?: string } = {},
) {
  await execute(
    pool,
    `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, before_state, after_state, reason, ip, user_agent)
     VALUES (?,?,?,?,CAST(? AS JSON),CAST(? AS JSON),?,?,?)`,
    [
      ctx.adminId, action, entity.type ?? null, entity.id === undefined || entity.id === null ? null : String(entity.id),
      JSON.stringify(data.before ?? null), JSON.stringify(data.after ?? null), data.reason ?? null, ctx.ip ?? null, ctx.userAgent?.slice(0, 255) ?? null,
    ],
  );
}

export const admins = {
  async login(email: string, password: string, ip?: string) {
    const a = await queryOne<RowDataPacket & { id: number; password_hash: string; status: string; locked_until: Date | null; failed_logins: number; name: string }>(
      pool,
      'SELECT * FROM admin_users WHERE email = ?',
      [email.trim().toLowerCase()],
    );
    if (a?.locked_until && new Date(a.locked_until).getTime() > Date.now()) throw new AppError('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', 429);
    const ok = await bcrypt.compare(password, a?.password_hash ?? '$2a$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
    if (!a || !ok || a.status !== 'active') {
      if (a) {
        await execute(
          pool,
          'UPDATE admin_users SET failed_logins = failed_logins + 1, locked_until = IF(failed_logins + 1 >= 5, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 15 MINUTE), locked_until) WHERE id = ?',
          [a.id],
        );
      }
      await audit({ adminId: a?.id ?? null, ip }, 'admin.login_failed', { type: 'admin', id: a?.id }, { after: { email } });
      throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password', 401);
    }
    await execute(pool, 'UPDATE admin_users SET failed_logins = 0, locked_until = NULL, last_login_at = UTC_TIMESTAMP(3), last_login_ip = ? WHERE id = ?', [ip ?? null, a.id]);
    const sid = uuid();
    await redis.set(keys.adminSession(sid), String(a.id), 'EX', env.ADMIN_TOKEN_TTL);
    const claims: AdminClaims = { sub: String(a.id), sid, typ: 'admin' };
    const token = jwt.sign(claims, env.JWT_ADMIN_SECRET, { expiresIn: env.ADMIN_TOKEN_TTL, algorithm: 'HS256', issuer: 'ludo-admin' });
    await audit({ adminId: a.id, ip }, 'admin.login', { type: 'admin', id: a.id });
    return { token, expiresIn: env.ADMIN_TOKEN_TTL, admin: await this.context(a.id, sid) };
  },

  async authenticate(token: string): Promise<AdminContext> {
    let claims: AdminClaims;
    try {
      claims = jwt.verify(token, env.JWT_ADMIN_SECRET, { algorithms: ['HS256'], issuer: 'ludo-admin' }) as unknown as AdminClaims;
    } catch {
      throw Errors.unauthorized('Admin session expired');
    }
    if (claims.typ !== 'admin' || !(await redis.get(keys.adminSession(claims.sid)))) throw Errors.unauthorized('Admin session ended');
    return this.context(Number(claims.sub), claims.sid);
  },

  async context(adminId: number, sessionId: string): Promise<AdminContext> {
    const a = await queryOne<RowDataPacket & { id: number; name: string; email: string; status: string; role: string }>(
      pool,
      'SELECT a.id, a.name, a.email, a.status, r.name role FROM admin_users a JOIN admin_roles r ON r.id = a.role_id WHERE a.id = ?',
      [adminId],
    );
    if (!a || a.status !== 'active') throw Errors.unauthorized('Admin disabled');
    const perms = await query<RowDataPacket & { perm_key: string }>(
      pool,
      'SELECT p.perm_key FROM admin_users a JOIN admin_role_permissions rp ON rp.role_id = a.role_id JOIN admin_permissions p ON p.id = rp.permission_id WHERE a.id = ?',
      [adminId],
    );
    return { adminId: a.id, sessionId, name: a.name, email: a.email, role: a.role, permissions: new Set(perms.map((p) => p.perm_key)) };
  },

  async logout(sessionId: string) {
    await redis.del(keys.adminSession(sessionId));
  },

  async verifyPassword(adminId: number, password: string) {
    const a = await queryOne<RowDataPacket & { password_hash: string }>(pool, 'SELECT password_hash FROM admin_users WHERE id = ?', [adminId]);
    if (!a || !(await bcrypt.compare(password, a.password_hash))) throw new AppError('CONFIRMATION_FAILED', 'Password confirmation failed', 403);
  },

  // ── admins & roles ──
  async list() {
    return query(pool, 'SELECT a.id, a.name, a.email, a.status, a.last_login_at, a.created_at, r.id role_id, r.name role FROM admin_users a JOIN admin_roles r ON r.id = a.role_id ORDER BY a.id');
  },
  async create(input: { name: string; email: string; password: string; roleId: number }) {
    try {
      const r = await execute(pool, 'INSERT INTO admin_users (name, email, password_hash, role_id) VALUES (?,?,?,?)', [
        input.name, input.email.trim().toLowerCase(), await bcrypt.hash(input.password, 11), input.roleId,
      ]);
      return r.insertId;
    } catch (e) {
      if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw Errors.conflict('EMAIL_TAKEN', 'An admin with this email exists');
      throw e;
    }
  },
  async update(id: number, input: { name?: string; roleId?: number; status?: 'active' | 'disabled'; password?: string }) {
    if (input.name) await execute(pool, 'UPDATE admin_users SET name = ? WHERE id = ?', [input.name, id]);
    if (input.roleId) await execute(pool, 'UPDATE admin_users SET role_id = ? WHERE id = ?', [input.roleId, id]);
    if (input.status) await execute(pool, 'UPDATE admin_users SET status = ? WHERE id = ?', [input.status, id]);
    if (input.password) await execute(pool, 'UPDATE admin_users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(input.password, 11), id]);
  },
  async roles() {
    const roles = await query<RowDataPacket & { id: number }>(pool, 'SELECT * FROM admin_roles ORDER BY id');
    const links = await query<RowDataPacket & { role_id: number; perm_key: string }>(
      pool,
      'SELECT rp.role_id, p.perm_key FROM admin_role_permissions rp JOIN admin_permissions p ON p.id = rp.permission_id',
    );
    return roles.map((r) => ({ ...r, permissions: links.filter((l) => l.role_id === r.id).map((l) => l.perm_key) }));
  },
  async saveRole(input: { id?: number; name: string; description?: string; permissions: string[] }) {
    const invalid = input.permissions.filter((p) => !(p in PERMISSIONS));
    if (invalid.length) throw new AppError('INVALID_PERMISSION', `Unknown permissions: ${invalid.join(', ')}`, 422);
    return withTransaction(async (conn) => {
      let id = input.id;
      if (id) {
        const r = await queryOne<RowDataPacket & { is_system: number; name: string }>(conn, 'SELECT * FROM admin_roles WHERE id = ?', [id]);
        if (!r) throw Errors.notFound('Role');
        if (r.is_system && r.name === 'Super Admin') throw Errors.conflict('SYSTEM_ROLE', 'The Super Admin role cannot be modified');
        await execute(conn, 'UPDATE admin_roles SET name = ?, description = ? WHERE id = ?', [input.name, input.description ?? null, id]);
        await execute(conn, 'DELETE FROM admin_role_permissions WHERE role_id = ?', [id]);
      } else {
        id = (await execute(conn, 'INSERT INTO admin_roles (name, description) VALUES (?,?)', [input.name, input.description ?? null])).insertId;
      }
      if (input.permissions.length) {
        await execute(conn, 'INSERT INTO admin_role_permissions (role_id, permission_id) SELECT ?, id FROM admin_permissions WHERE perm_key IN (?)', [id, input.permissions]);
      }
      return id;
    });
  },

  // ── player management ──
  async users(f: { search?: string; status?: string; page: number; pageSize: number }) {
    const where = ['u.deleted_at IS NULL'];
    const params: unknown[] = [];
    if (f.search) {
      where.push('(u.username LIKE ? OR u.email LIKE ? OR u.user_code = ? OR p.display_name LIKE ?)');
      params.push(`%${f.search}%`, `%${f.search}%`, f.search, `%${f.search}%`);
    }
    if (f.status) {
      where.push('u.status = ?');
      params.push(f.status);
    }
    const w = where.join(' AND ');
    const [{ total }] = await query<RowDataPacket & { total: number }>(pool, `SELECT COUNT(*) total FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE ${w}`, params);
    const items = await query(
      pool,
      `SELECT u.id, u.user_code, u.username, u.email, u.google_sub IS NOT NULL AS google_linked, u.is_guest, u.status, u.created_at, u.last_login_at, p.display_name, p.avatar_url,
         p.total_matches, p.wins, w.available, w.reserved
       FROM users u JOIN user_profiles p ON p.user_id = u.id JOIN user_wallets w ON w.user_id = u.id WHERE ${w} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize],
    );
    return { items, total: Number(total), page: f.page, pageSize: f.pageSize };
  },

  async userDetail(id: number) {
    const u = await queryOne(
      pool,
      `SELECT u.*, p.*, w.available, w.reserved, w.lifetime_earned, w.lifetime_spent FROM users u JOIN user_profiles p ON p.user_id = u.id
       JOIN user_wallets w ON w.user_id = u.id WHERE u.id = ?`,
      [id],
    );
    if (!u) throw Errors.notFound('User');
    const row = u as Record<string, unknown>;
    row.google_linked = row.google_sub != null;
    delete row.google_sub;
    const security = await query(pool, 'SELECT event_type, severity, details, created_at FROM security_events WHERE user_id = ? ORDER BY id DESC LIMIT 20', [id]);
    const sameDevice = (u as { device_id?: string }).device_id
      ? await query(pool, 'SELECT id, username, status FROM users WHERE device_id = ? AND id <> ? LIMIT 20', [(u as { device_id: string }).device_id, id])
      : [];
    return { user: u, security, sameDevice };
  },

  async updateUser(id: number, input: { displayName?: string; username?: string }) {
    if (input.displayName) await execute(pool, 'UPDATE user_profiles SET display_name = ? WHERE user_id = ?', [input.displayName, id]);
    if (input.username) {
      try {
        await execute(pool, 'UPDATE users SET username = ? WHERE id = ?', [input.username, id]);
      } catch (e) {
        if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw Errors.conflict('USERNAME_TAKEN', 'Username taken');
        throw e;
      }
    }
  },

  async setUserStatus(id: number, status: 'active' | 'suspended' | 'banned', reason: string | null) {
    const r = await execute(pool, 'UPDATE users SET status = ?, status_reason = ? WHERE id = ?', [status, reason, id]);
    if (!r.affectedRows) throw Errors.notFound('User');
    if (status !== 'active') {
      await execute(pool, "UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL", [status, id]);
    }
  },

  /** Audited, idempotent (per idempotency key) point adjustment. */
  async adjustPoints(adminId: number, userId: number, amount: number, reason: string, reference: string) {
    if (!Number.isSafeInteger(amount) || amount === 0) throw new AppError('INVALID_AMOUNT', 'Amount must be a non-zero integer', 422);
    const result = await withTransaction(async (conn) => {
      const before = await wallet.get(conn, userId);
      const op = {
        userId, amount: Math.abs(amount), referenceType: 'admin_adjust', referenceId: reference,
        description: `Admin adjustment: ${reason}`.slice(0, 255), actor: { type: 'admin' as const, id: adminId },
      };
      const tx = amount > 0 ? await wallet.credit(conn, { ...op, type: 'admin_credit', source: SYS.admin }) : await wallet.debit(conn, { ...op, type: 'admin_debit', sink: SYS.admin });
      return { before, after: { available: tx.available, reserved: tx.reserved }, transactionId: tx.transactionId, duplicate: tx.duplicate };
    });
    realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
    if (!result.duplicate) {
      await notifications.send(userId, {
        type: 'system', title: amount > 0 ? `+${amount} points added` : `${amount} points adjusted`, body: reason, dedupeKey: `adj:${reference}`,
      });
    }
    return result;
  },

  // ── dashboard & reports ──
  async dashboard() {
    const [[users], [matchesRow], [tour], [points], [botsRow], daily, online] = await Promise.all([
      query<RowDataPacket>(pool, `SELECT COUNT(*) total, SUM(created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)) new_24h,
        SUM(last_login_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)) active_24h, SUM(last_login_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)) active_7d FROM users WHERE deleted_at IS NULL`),
      query<RowDataPacket>(pool, `SELECT COUNT(*) total, SUM(status IN ('waiting','active')) active, SUM(status = 'completed') completed, SUM(status = 'cancelled') cancelled FROM matches`),
      query<RowDataPacket>(pool, `SELECT COUNT(*) total, SUM(status = 'registration_open') open, SUM(status = 'in_progress') live, SUM(status = 'completed') completed FROM tournaments WHERE deleted_at IS NULL`),
      query<RowDataPacket>(pool, 'SELECT SUM(available) available, SUM(reserved) reserved FROM user_wallets'),
      query<RowDataPacket>(pool, "SELECT COUNT(*) total, SUM(status = 'active') active FROM bots WHERE deleted_at IS NULL"),
      query<RowDataPacket>(
        pool,
        `SELECT DATE(created_at) day, COUNT(*) matches, SUM(status = 'completed') completed FROM matches
         WHERE created_at > DATE_SUB(UTC_DATE(), INTERVAL 13 DAY) GROUP BY DATE(created_at) ORDER BY day`,
      ),
      redis.scard(keys.online()),
    ]);
    const signups = await query<RowDataPacket>(
      pool,
      'SELECT DATE(created_at) day, COUNT(*) signups FROM users WHERE created_at > DATE_SUB(UTC_DATE(), INTERVAL 13 DAY) GROUP BY DATE(created_at) ORDER BY day',
    );
    return { users: { ...users, online }, matches: matchesRow, tournaments: tour, points, bots: botsRow, daily, signups };
  },

  async reports(from: string, to: string) {
    const range = [from, to];
    const [dailyUsers, dailyMatches, completion, tournamentsRows, txByType, botPerf, commission, suspicious] = await Promise.all([
      query(pool, `SELECT DATE(last_login_at) day, COUNT(*) active_users FROM users WHERE last_login_at BETWEEN ? AND ? GROUP BY day ORDER BY day`, range),
      query(pool, `SELECT DATE(created_at) day, mode, COUNT(*) matches FROM matches WHERE created_at BETWEEN ? AND ? GROUP BY day, mode ORDER BY day`, range),
      query(pool, `SELECT COUNT(*) total, SUM(status = 'completed') completed, ROUND(100 * SUM(status = 'completed') / NULLIF(COUNT(*),0), 1) completion_rate,
        SUM(end_reason = 'abandoned') abandoned, SUM(end_reason = 'duration_limit') timed_out FROM matches WHERE created_at BETWEEN ? AND ?`, range),
      query(pool, `SELECT t.id, t.name, t.status, t.participant_count, t.entry_fee, t.prize_pool,
        (SELECT COUNT(*) FROM tournament_participants p WHERE p.tournament_id = t.id AND p.is_bot = 1) bot_count
        FROM tournaments t WHERE t.starts_at BETWEEN ? AND ? ORDER BY t.starts_at`, range),
      query(pool, `SELECT type, COUNT(*) count, SUM(amount) amount FROM wallet_transactions WHERE created_at BETWEEN ? AND ? GROUP BY type ORDER BY type`, range),
      query(pool, `SELECT b.difficulty, COUNT(DISTINCT mp.match_id) matches, SUM(mp.final_rank = 1) wins,
        ROUND(100 * SUM(mp.final_rank = 1) / NULLIF(COUNT(*),0), 1) win_rate FROM match_players mp JOIN bots b ON b.id = mp.bot_id
        JOIN matches m ON m.id = mp.match_id WHERE m.created_at BETWEEN ? AND ? AND m.status = 'completed' GROUP BY b.difficulty`, range),
      query(pool, `SELECT DATE(t.created_at) day,
        SUM(CASE WHEN t.type = 'match_commission' THEN t.amount ELSE 0 END) commission,
        SUM(CASE WHEN t.type = 'match_subsidy' THEN t.amount ELSE 0 END) bot_subsidy
        FROM wallet_transactions t WHERE t.user_id IS NULL AND t.created_at BETWEEN ? AND ? GROUP BY day ORDER BY day`, range),
      query(pool, `SELECT s.id, s.user_id, u.username, s.match_id, s.event_type, s.severity, s.details, s.created_at FROM security_events s
        LEFT JOIN users u ON u.id = s.user_id WHERE s.created_at BETWEEN ? AND ? ORDER BY s.id DESC LIMIT 200`, range),
    ]);
    const multiAccounts = await query(
      pool,
      `SELECT device_id, COUNT(*) accounts, GROUP_CONCAT(username ORDER BY id SEPARATOR ', ') usernames FROM users
       WHERE device_id IS NOT NULL GROUP BY device_id HAVING COUNT(*) > 2 ORDER BY accounts DESC LIMIT 50`,
    );
    const ledger = await wallet.verifyIntegrity();
    return { dailyUsers, dailyMatches, completion: completion[0], tournaments: tournamentsRows, transactions: txByType, botPerformance: botPerf, commission, suspicious, multiAccounts, ledger };
  },

  async auditLogs(f: { adminId?: number; entityType?: string; page: number; pageSize: number }) {
    const where: string[] = ['1=1'];
    const params: unknown[] = [];
    if (f.adminId) (where.push('l.admin_id = ?'), params.push(f.adminId));
    if (f.entityType) (where.push('l.entity_type = ?'), params.push(f.entityType));
    return query(
      pool,
      `SELECT l.*, a.name admin_name FROM admin_audit_logs l LEFT JOIN admin_users a ON a.id = l.admin_id WHERE ${where.join(' AND ')}
       ORDER BY l.id DESC LIMIT ? OFFSET ?`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize],
    );
  },
};
