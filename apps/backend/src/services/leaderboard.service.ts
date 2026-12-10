import type { RowDataPacket } from 'mysql2/promise';
import { pool, query } from '../database/pool';
import { keys, redis } from '../redis/client';

/** ISO week key, e.g. 2026-W50 (UTC). */
export function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Score = wins + points/1e10 → ranks by wins, ties broken by points earned. */
const score = (wins: number, points: number) => wins + Math.min(points, 9_999_999_999) / 1e10;

export const leaderboard = {
  async recordMatch(userId: number, won: boolean, reward: number) {
    const inc = (won ? 1 : 0) + Math.min(reward, 9_999_999_999) / 1e10;
    if (inc === 0) return;
    const wk = keys.lbWeekly(isoWeek());
    await redis.multi().zincrby(wk, inc, String(userId)).expire(wk, 21 * 86400).zincrby(keys.lbAll(), inc, String(userId)).exec();
  },

  async top(period: 'weekly' | 'alltime', limit = 50, userId?: number) {
    const key = period === 'weekly' ? keys.lbWeekly(isoWeek()) : keys.lbAll();
    const raw = await redis.zrevrange(key, 0, limit - 1, 'WITHSCORES');
    const entries: { userId: number; score: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) entries.push({ userId: Number(raw[i]), score: Number(raw[i + 1]) });
    const ids = entries.map((e) => e.userId);
    const profiles = ids.length
      ? await query<RowDataPacket & { user_id: number; display_name: string; avatar_url: string | null; user_code: string }>(
          pool,
          'SELECT p.user_id, p.display_name, p.avatar_url, u.user_code FROM user_profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id IN (?)',
          [ids],
        )
      : [];
    const items = entries.map((e, i) => {
      const p = profiles.find((x) => x.user_id === e.userId);
      return {
        rank: i + 1,
        userId: e.userId,
        displayName: p?.display_name ?? 'Player',
        avatarUrl: p?.avatar_url ?? null,
        userCode: p?.user_code ?? '',
        wins: Math.floor(e.score),
        points: Math.round((e.score - Math.floor(e.score)) * 1e10),
      };
    });
    let me: { rank: number | null; wins: number; points: number } | null = null;
    if (userId) {
      const [rank, s] = await Promise.all([redis.zrevrank(key, String(userId)), redis.zscore(key, String(userId))]);
      const sc = Number(s ?? 0);
      me = { rank: rank === null ? null : rank + 1, wins: Math.floor(sc), points: Math.round((sc - Math.floor(sc)) * 1e10) };
    }
    return { period, items, me };
  },

  /** Rebuild both boards from MySQL (source of truth) — run by the maintenance worker. */
  async rebuild() {
    const all = await query<RowDataPacket & { user_id: number; wins: number; earned: number }>(
      pool,
      'SELECT user_id, wins, total_points_earned earned FROM user_profiles WHERE wins > 0 OR total_points_earned > 0',
    );
    const week = await query<RowDataPacket & { user_id: number; wins: number; earned: number }>(
      pool,
      `SELECT mp.user_id, SUM(mp.final_rank = 1) wins, SUM(mp.reward) earned FROM match_players mp JOIN matches m ON m.id = mp.match_id
       WHERE mp.user_id IS NOT NULL AND m.mode <> 'tournament' AND m.status = 'completed'
         AND m.ended_at >= DATE_SUB(UTC_DATE(), INTERVAL WEEKDAY(UTC_DATE()) DAY) GROUP BY mp.user_id`,
    );
    const wk = keys.lbWeekly(isoWeek());
    const m = redis.multi().del(keys.lbAll(), wk);
    for (const r of all) m.zadd(keys.lbAll(), score(Number(r.wins), Number(r.earned)), String(r.user_id));
    for (const r of week) m.zadd(wk, score(Number(r.wins), Number(r.earned)), String(r.user_id));
    m.expire(wk, 21 * 86400);
    await m.exec();
    return { alltime: all.length, weekly: week.length };
  },
};
