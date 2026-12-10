import { execute, pool } from '../database/pool';
import { keys, redis } from '../redis/client';
import { AppError } from '../utils/errors';
import { settings } from './settings.service';

/** Codes that indicate a client tried something the rules don't allow (possible tampering). */
const SUSPICIOUS_CODES = new Set(['NOT_YOUR_TURN', 'ILLEGAL_MOVE', 'INVALID_PHASE', 'FORBIDDEN', 'INVALID_DICE']);

export const security = {
  async log(e: { userId?: number | null; matchId?: string | null; type: string; severity?: 'low' | 'medium' | 'high'; details?: unknown; ip?: string | null }) {
    await execute(pool, 'INSERT INTO security_events (user_id, match_id, event_type, severity, details, ip) VALUES (?,?,?,?,CAST(? AS JSON),?)', [
      e.userId ?? null,
      e.matchId ?? null,
      e.type,
      e.severity ?? 'low',
      JSON.stringify(e.details ?? {}),
      e.ip ?? null,
    ]);
  },

  /** Counts rule violations per user per minute; flags users who exceed the configured threshold. */
  async recordInvalidAction(userId: number, matchId: string, err: unknown) {
    const code = err instanceof AppError ? err.code : null;
    if (!code || !SUSPICIOUS_CODES.has(code)) return;
    const k = keys.invalidActions(userId);
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, 60);
    const limit = await settings.get('security.max_invalid_actions_per_minute');
    if (n === limit) {
      await this.log({ userId, matchId, type: 'invalid_action_burst', severity: 'medium', details: { count: n, lastCode: code } });
    }
  },
};
