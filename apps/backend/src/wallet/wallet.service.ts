import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { execute, pool, queryOne, type Db } from '../database/pool';
import { AppError, Errors } from '../utils/errors';
import { uuid } from '../utils/crypto';

export type TxType =
  | 'signup_bonus'
  | 'daily_reward'
  | 'match_entry_reserve'
  | 'match_entry_release'
  | 'match_entry_capture'
  | 'match_reward'
  | 'match_commission'
  | 'match_subsidy'
  | 'tournament_entry'
  | 'tournament_prize'
  | 'tournament_refund'
  | 'admin_credit'
  | 'admin_debit'
  | 'recharge';

/** Named system accounts of the double-entry ledger. */
export const SYS = {
  promotions: 'system:promotions',
  matchPool: 'system:match_pool',
  commission: 'system:commission',
  houseSubsidy: 'system:house_subsidy',
  tournamentPool: 'system:tournament_pool',
  admin: 'system:admin',
  /** Coins sold through UPI recharges. */
  recharge: 'system:recharge',
} as const;

const userAvail = (id: number) => `user:${id}:available`;
const userReserved = (id: number) => `user:${id}:reserved`;

export interface WalletOp {
  userId: number;
  type: TxType;
  amount: number;
  referenceType: string;
  referenceId: string;
  matchId?: string | null;
  tournamentId?: number | null;
  description?: string;
  actor?: { type: 'system' | 'user' | 'admin'; id?: number | null };
}

export interface WalletResult {
  transactionId: number;
  txUuid: string;
  available: number;
  reserved: number;
  duplicate: boolean;
}

interface WalletRow extends RowDataPacket {
  available: number;
  reserved: number;
}

type Kind = 'credit' | 'debit' | 'reserve' | 'release' | 'capture';

function assertAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new AppError('INVALID_AMOUNT', 'Amount must be a positive integer');
}

async function findExisting(conn: Db, op: WalletOp) {
  return queryOne<RowDataPacket & { id: number; tx_uuid: string }>(
    conn,
    'SELECT id, tx_uuid FROM wallet_transactions WHERE user_key = ? AND type = ? AND reference_type = ? AND reference_id = ?',
    [op.userId, op.type, op.referenceType, op.referenceId],
  );
}

/**
 * Core wallet mutation. MUST be called inside a transaction (`withTransaction`).
 * 1. Locks the wallet row (SELECT … FOR UPDATE) — serialises concurrent spending per user.
 * 2. Returns the existing transaction if this (type, reference) was already applied (idempotent).
 * 3. Validates balances (never negative), updates the wallet, writes the transaction and two ledger lines.
 */
async function mutate(conn: PoolConnection, kind: Kind, op: WalletOp, counterAccount: string): Promise<WalletResult> {
  assertAmount(op.amount);
  const w = await queryOne<WalletRow>(conn, 'SELECT available, reserved FROM user_wallets WHERE user_id = ? FOR UPDATE', [op.userId]);
  if (!w) throw Errors.notFound('Wallet');

  const existing = await findExisting(conn, op);
  if (existing) return { transactionId: existing.id, txUuid: existing.tx_uuid, available: w.available, reserved: w.reserved, duplicate: true };

  let available = w.available;
  let reserved = w.reserved;
  let from: string;
  let to: string;
  let earned = 0;
  let spent = 0;
  switch (kind) {
    case 'credit':
      available += op.amount;
      from = counterAccount;
      to = userAvail(op.userId);
      earned = op.amount;
      break;
    case 'debit':
      if (available < op.amount) throw Errors.insufficientBalance();
      available -= op.amount;
      from = userAvail(op.userId);
      to = counterAccount;
      spent = op.amount;
      break;
    case 'reserve':
      if (available < op.amount) throw Errors.insufficientBalance();
      available -= op.amount;
      reserved += op.amount;
      from = userAvail(op.userId);
      to = userReserved(op.userId);
      break;
    case 'release':
      if (reserved < op.amount) throw new AppError('RESERVATION_MISMATCH', 'Reserved balance is lower than the release amount', 409);
      reserved -= op.amount;
      available += op.amount;
      from = userReserved(op.userId);
      to = userAvail(op.userId);
      break;
    case 'capture':
      if (reserved < op.amount) throw new AppError('RESERVATION_MISMATCH', 'Reserved balance is lower than the capture amount', 409);
      reserved -= op.amount;
      from = userReserved(op.userId);
      to = counterAccount;
      spent = op.amount;
      break;
  }

  await execute(
    conn,
    `UPDATE user_wallets SET available = ?, reserved = ?, lifetime_earned = lifetime_earned + ?, lifetime_spent = lifetime_spent + ?,
       version = version + 1 WHERE user_id = ?`,
    [available, reserved, earned, spent, op.userId],
  );
  const txUuid = uuid();
  const res = await execute(
    conn,
    `INSERT INTO wallet_transactions (tx_uuid, user_id, type, direction, amount, available_before, available_after,
       reserved_before, reserved_after, reference_type, reference_id, match_id, tournament_id, description, actor_type, actor_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      txUuid, op.userId, op.type, kind, op.amount, w.available, available, w.reserved, reserved,
      op.referenceType, op.referenceId, op.matchId ?? null, op.tournamentId ?? null, op.description ?? null,
      op.actor?.type ?? 'system', op.actor?.id ?? null,
    ],
  );
  await writeLedger(conn, res.insertId, from, to, op.amount);
  return { transactionId: res.insertId, txUuid, available, reserved, duplicate: false };
}

async function writeLedger(conn: Db, txId: number, from: string, to: string, amount: number) {
  await execute(conn, 'INSERT INTO wallet_ledger_entries (transaction_id, account, debit, credit) VALUES (?,?,?,0), (?,?,0,?)', [
    txId, from, amount, txId, to, amount,
  ]);
}

export const wallet = {
  /** Points enter the user's available balance from a system account. */
  credit: (conn: PoolConnection, op: WalletOp & { source: string }) => mutate(conn, 'credit', op, op.source),
  /** Points leave the user's available balance to a system account. */
  debit: (conn: PoolConnection, op: WalletOp & { sink: string }) => mutate(conn, 'debit', op, op.sink),
  /** Move available → reserved (match entry hold). */
  reserve: (conn: PoolConnection, op: WalletOp) => mutate(conn, 'reserve', op, ''),
  /** Move reserved → available (refund of a hold). */
  release: (conn: PoolConnection, op: WalletOp) => mutate(conn, 'release', op, ''),
  /** Consume a hold into a system account (entry fee paid). */
  capture: (conn: PoolConnection, op: WalletOp & { sink: string }) => mutate(conn, 'capture', op, op.sink),

  /** System-to-system transfer (commission, house subsidy). Idempotent on (type, reference). */
  async systemTransfer(
    conn: PoolConnection,
    t: { type: TxType; amount: number; from: string; to: string; referenceType: string; referenceId: string; matchId?: string | null; tournamentId?: number | null; description?: string },
  ) {
    assertAmount(t.amount);
    const existing = await queryOne<RowDataPacket & { id: number }>(
      conn,
      'SELECT id FROM wallet_transactions WHERE user_key = 0 AND type = ? AND reference_type = ? AND reference_id = ?',
      [t.type, t.referenceType, t.referenceId],
    );
    if (existing) return existing.id;
    const res = await execute(
      conn,
      `INSERT INTO wallet_transactions (tx_uuid, user_id, type, direction, amount, reference_type, reference_id, match_id, tournament_id, description)
       VALUES (?, NULL, ?, 'system', ?, ?, ?, ?, ?, ?)`,
      [uuid(), t.type, t.amount, t.referenceType, t.referenceId, t.matchId ?? null, t.tournamentId ?? null, t.description ?? null],
    );
    await writeLedger(conn, res.insertId, t.from, t.to, t.amount);
    return res.insertId;
  },

  async create(conn: PoolConnection, userId: number) {
    await execute(conn, 'INSERT IGNORE INTO user_wallets (user_id) VALUES (?)', [userId]);
  },

  async get(db: Db, userId: number) {
    const w = await queryOne<RowDataPacket & { available: number; reserved: number; lifetime_earned: number; lifetime_spent: number }>(
      db,
      'SELECT available, reserved, lifetime_earned, lifetime_spent FROM user_wallets WHERE user_id = ?',
      [userId],
    );
    if (!w) throw Errors.notFound('Wallet');
    return { available: Number(w.available), reserved: Number(w.reserved), lifetimeEarned: Number(w.lifetime_earned), lifetimeSpent: Number(w.lifetime_spent) };
  },

  /** Ledger integrity check: every transaction must balance, and user accounts must match wallet rows. */
  async verifyIntegrity(db: Db = pool) {
    const unbalanced = await queryOne<RowDataPacket & { n: number }>(
      db,
      `SELECT COUNT(*) n FROM (SELECT transaction_id FROM wallet_ledger_entries GROUP BY transaction_id HAVING SUM(debit) <> SUM(credit)) x`,
    );
    const mismatched = await queryOne<RowDataPacket & { n: number }>(
      db,
      `SELECT COUNT(*) n FROM user_wallets w LEFT JOIN (
         SELECT CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(account, ':', 2), ':', -1) AS UNSIGNED) uid,
                SUM(CASE WHEN account LIKE '%:available' THEN credit - debit ELSE 0 END) avail,
                SUM(CASE WHEN account LIKE '%:reserved' THEN credit - debit ELSE 0 END) resv
         FROM wallet_ledger_entries WHERE account LIKE 'user:%' GROUP BY uid) l ON l.uid = w.user_id
       WHERE w.available <> IFNULL(l.avail, 0) OR w.reserved <> IFNULL(l.resv, 0)`,
    );
    return { unbalancedTransactions: Number(unbalanced?.n ?? 0), mismatchedWallets: Number(mismatched?.n ?? 0) };
  },
};
