import type { RowDataPacket } from 'mysql2/promise';
import webpush from 'web-push';
import { ServerEvents } from '@ludo/engine';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { execute, pool, query } from '../database/pool';
import { enqueue } from '../queues/queues';
import { realtime } from '../sockets/realtime';
import { sha256 } from '../utils/crypto';

export type NotificationType =
  | 'match_found'
  | 'opponent_joined'
  | 'match_starting'
  | 'match_result'
  | 'reward'
  | 'tournament_registered'
  | 'tournament_announcement'
  | 'tournament_schedule'
  | 'tournament_match_ready'
  | 'tournament_result'
  | 'reconnect'
  | 'system';

const pushEnabled = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
if (pushEnabled) webpush.setVapidDetails(env.VAPID_SUBJECT ?? 'mailto:admin@example.com', env.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);

export const notifications = {
  pushEnabled,

  /** Persist + deliver in-app (socket). `push: true` also queues a web-push delivery. */
  async send(
    userId: number,
    n: { type: NotificationType; title: string; body?: string; data?: Record<string, unknown>; dedupeKey?: string; push?: boolean },
  ) {
    const res = await execute(
      pool,
      `INSERT IGNORE INTO notifications (user_id, type, title, body, data, dedupe_key) VALUES (?,?,?,?,CAST(? AS JSON),?)`,
      [userId, n.type, n.title, n.body ?? null, JSON.stringify(n.data ?? {}), n.dedupeKey ?? null],
    );
    if (res.affectedRows === 0) return null; // deduplicated
    const payload = { id: res.insertId, type: n.type, title: n.title, body: n.body ?? null, data: n.data ?? {}, createdAt: new Date().toISOString() };
    realtime.toUser(userId, ServerEvents.Notification, payload);
    if (n.push && pushEnabled) await enqueue('system.push', { userId, title: n.title, body: n.body ?? '', data: n.data });
    return payload;
  },

  async list(userId: number, limit = 30, before?: number) {
    const rows = await query<RowDataPacket>(
      pool,
      `SELECT id, type, title, body, data, read_at, created_at FROM notifications
       WHERE user_id = ? ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`,
      before ? [userId, before, limit] : [userId, limit],
    );
    const [unread] = await query<RowDataPacket & { n: number }>(pool, 'SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL', [userId]);
    return { items: rows, unread: Number(unread?.n ?? 0) };
  },

  async markRead(userId: number, ids: number[] | 'all') {
    if (ids === 'all') {
      await execute(pool, 'UPDATE notifications SET read_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND read_at IS NULL', [userId]);
    } else if (ids.length) {
      await execute(pool, 'UPDATE notifications SET read_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND id IN (?) AND read_at IS NULL', [userId, ids]);
    }
  },

  async subscribePush(userId: number, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    await execute(
      pool,
      `INSERT INTO push_subscriptions (user_id, endpoint, endpoint_hash, p256dh, auth) VALUES (?,?,?,?,?)
       ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), p256dh = VALUES(p256dh), auth = VALUES(auth)`,
      [userId, sub.endpoint, sha256(sub.endpoint), sub.keys.p256dh, sub.keys.auth],
    );
  },

  /** Worker-side delivery of web push; expired subscriptions are removed. */
  async deliverPush(userId: number, title: string, body: string, data?: Record<string, unknown>) {
    if (!pushEnabled) return 0;
    const subs = await query<RowDataPacket & { id: number; endpoint: string; p256dh: string; auth: string }>(
      pool,
      'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?',
      [userId],
    );
    let sent = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title, body, data }), { TTL: 600 });
        sent++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await execute(pool, 'DELETE FROM push_subscriptions WHERE id = ?', [s.id]);
        else logger.warn({ err, userId }, 'web push failed');
      }
    }
    return sent;
  },
};
