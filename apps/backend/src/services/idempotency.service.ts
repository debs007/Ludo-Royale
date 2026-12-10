import type { RowDataPacket } from 'mysql2/promise';
import { execute, pool, queryOne } from '../database/pool';
import { AppError } from '../utils/errors';
import { sha256, stableStringify } from '../utils/crypto';

export interface IdempotentResult {
  status: number;
  body: unknown;
  replayed: boolean;
}

interface IdemRow extends RowDataPacket {
  id: number;
  request_hash: string;
  status: 'processing' | 'completed' | 'failed';
  response_code: number | null;
  response_body: unknown;
  updated_at: Date;
}

const TTL_HOURS = 24;
const STALE_PROCESSING_MS = 60_000;

/**
 * Executes `fn` at most once per (owner, scope, key). A repeated request with the same key and
 * payload returns the stored result; the same key with a different payload is rejected.
 * Client errors (4xx) are stored as final results; server errors free the key for a retry.
 */
export async function runIdempotent(
  owner: { type: 'user' | 'admin' | 'system'; id: number },
  scope: string,
  key: string,
  payload: unknown,
  fn: () => Promise<{ status: number; body: unknown }>,
): Promise<IdempotentResult> {
  if (!key || key.length < 8 || key.length > 128 || !/^[A-Za-z0-9_\-:.]+$/.test(key)) {
    throw new AppError('IDEMPOTENCY_KEY_INVALID', 'A valid Idempotency-Key header (8–128 chars) is required', 400);
  }
  const hash = sha256(stableStringify(payload ?? null));
  const params = [owner.type, owner.id, scope, key];

  try {
    await execute(
      pool,
      `INSERT INTO idempotency_keys (owner_type, owner_id, scope, idem_key, request_hash, status, expires_at)
       VALUES (?, ?, ?, ?, ?, 'processing', DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ${TTL_HOURS} HOUR))`,
      [...params, hash],
    );
  } catch (err) {
    if ((err as { code?: string }).code !== 'ER_DUP_ENTRY') throw err;
    const row = await queryOne<IdemRow>(
      pool,
      'SELECT id, request_hash, status, response_code, response_body, updated_at FROM idempotency_keys WHERE owner_type=? AND owner_id=? AND scope=? AND idem_key=?',
      params,
    );
    if (!row) throw err;
    if (row.request_hash !== hash) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request', 422);
    }
    if (row.status === 'completed') {
      const body = typeof row.response_body === 'string' ? JSON.parse(row.response_body) : row.response_body;
      return { status: row.response_code ?? 200, body, replayed: true };
    }
    const stale = Date.now() - new Date(row.updated_at).getTime() > STALE_PROCESSING_MS;
    if (row.status === 'processing' && !stale) {
      throw new AppError('IDEMPOTENCY_IN_PROGRESS', 'This request is already being processed', 409);
    }
    // failed or stale → take over the key atomically
    const claimed = await execute(
      pool,
      `UPDATE idempotency_keys SET status='processing', updated_at=UTC_TIMESTAMP(3) WHERE id=? AND status=? AND updated_at=?`,
      [row.id, row.status, row.updated_at],
    );
    if (claimed.affectedRows !== 1) throw new AppError('IDEMPOTENCY_IN_PROGRESS', 'This request is already being processed', 409);
  }

  try {
    const result = await fn();
    await execute(
      pool,
      `UPDATE idempotency_keys SET status='completed', response_code=?, response_body=CAST(? AS JSON) WHERE owner_type=? AND owner_id=? AND scope=? AND idem_key=?`,
      [result.status, JSON.stringify(result.body ?? null), ...params],
    );
    return { ...result, replayed: false };
  } catch (err) {
    if (err instanceof AppError && err.status < 500) {
      const body = { error: { code: err.code, message: err.message, details: err.details } };
      await execute(
        pool,
        `UPDATE idempotency_keys SET status='completed', response_code=?, response_body=CAST(? AS JSON) WHERE owner_type=? AND owner_id=? AND scope=? AND idem_key=?`,
        [err.status, JSON.stringify(body), ...params],
      );
    } else {
      await execute(pool, `UPDATE idempotency_keys SET status='failed' WHERE owner_type=? AND owner_id=? AND scope=? AND idem_key=?`, params);
    }
    throw err;
  }
}

export async function purgeExpiredIdempotencyKeys() {
  const r = await execute(pool, 'DELETE FROM idempotency_keys WHERE expires_at < UTC_TIMESTAMP(3) LIMIT 10000');
  return r.affectedRows;
}
