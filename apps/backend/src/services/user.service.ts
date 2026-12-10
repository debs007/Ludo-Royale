import type { RowDataPacket } from 'mysql2/promise';
import { ServerEvents } from '@ludo/engine';
import { execute, pool, query, queryOne, withTransaction } from '../database/pool';
import { realtime } from '../sockets/realtime';
import { AppError, Errors } from '../utils/errors';
import { SYS, wallet } from '../wallet/wallet.service';
import { settings } from './settings.service';
import { notifications } from './notification.service';

/** Built-in avatar set served by the web app (public/avatars/*.svg). */
export const PRESET_AVATARS = Array.from({ length: 12 }, (_, i) => `/avatars/avatar-${String(i + 1).padStart(2, '0')}.svg`);

const today = () => new Date().toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

export const users = {
  async me(userId: number) {
    const u = await queryOne<RowDataPacket>(
      pool,
      `SELECT u.id, u.user_code, u.username, u.email, u.google_sub IS NOT NULL AS google_linked, u.is_guest, u.status, u.created_at,
         p.display_name, p.avatar_url, p.bio, p.country, p.total_matches, p.wins, p.losses, p.total_points_earned, p.total_points_spent,
         p.tournaments_played, p.tournaments_won, p.captures, p.daily_streak, p.last_daily_claim
       FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ?`,
      [userId],
    );
    if (!u) throw Errors.notFound('User');
    const w = await wallet.get(pool, userId);
    return {
      id: u.id, userCode: u.user_code, username: u.username, email: u.email, googleLinked: Boolean(u.google_linked), isGuest: Boolean(u.is_guest),
      displayName: u.display_name, avatarUrl: u.avatar_url, bio: u.bio, country: u.country, createdAt: u.created_at,
      stats: {
        totalMatches: u.total_matches, wins: u.wins, losses: u.losses,
        winRate: u.total_matches ? Math.round((u.wins / u.total_matches) * 1000) / 10 : 0,
        pointsEarned: Number(u.total_points_earned), pointsSpent: Number(u.total_points_spent),
        tournamentsPlayed: u.tournaments_played, tournamentsWon: u.tournaments_won, captures: u.captures,
      },
      wallet: w,
      daily: { streak: u.daily_streak, claimedToday: u.last_daily_claim && new Date(u.last_daily_claim).toISOString().slice(0, 10) === today() },
    };
  },

  async updateProfile(userId: number, p: { displayName?: string; avatarUrl?: string | null; bio?: string | null; country?: string | null }) {
    if (p.avatarUrl && !PRESET_AVATARS.includes(p.avatarUrl) && !p.avatarUrl.startsWith('/uploads/avatars/') && !/^https:\/\/lh\d\.googleusercontent\.com\//.test(p.avatarUrl)) {
      throw new AppError('INVALID_AVATAR', 'Choose one of the available avatars or upload a picture', 422);
    }
    const sets: string[] = [];
    const params: unknown[] = [];
    if (p.displayName !== undefined) (sets.push('display_name = ?'), params.push(p.displayName.trim()));
    if (p.avatarUrl !== undefined) (sets.push('avatar_url = ?'), params.push(p.avatarUrl));
    if (p.bio !== undefined) (sets.push('bio = ?'), params.push(p.bio));
    if (p.country !== undefined) (sets.push('country = ?'), params.push(p.country));
    if (sets.length) await execute(pool, `UPDATE user_profiles SET ${sets.join(', ')} WHERE user_id = ?`, [...params, userId]);
    return this.me(userId);
  },

  async transactions(userId: number, limit = 30, beforeId?: number) {
    return query(
      pool,
      `SELECT id, tx_uuid, type, direction, amount, available_after, reserved_after, reference_type, reference_id, match_id, tournament_id, description, created_at
       FROM wallet_transactions WHERE user_id = ? ${beforeId ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`,
      beforeId ? [userId, beforeId, limit] : [userId, limit],
    );
  },

  async tournamentHistory(userId: number) {
    return query(
      pool,
      `SELECT t.id, t.name, t.banner_url, t.status, t.starts_at, t.ends_at, t.entry_fee, tp.status participant_status, tp.final_place, tp.eliminated_round,
         (SELECT amount FROM tournament_prizes pr WHERE pr.tournament_id = t.id AND pr.awarded_user_id = tp.user_id LIMIT 1) prize
       FROM tournament_participants tp JOIN tournaments t ON t.id = tp.tournament_id WHERE tp.user_id = ? ORDER BY t.starts_at DESC LIMIT 50`,
      [userId],
    );
  },

  /** Daily reward with streaks; one claim per UTC day, enforced by a unique (user, date) key. */
  async claimDaily(userId: number) {
    const rewards = await settings.get('wallet.daily_rewards');
    const res = await withTransaction(async (conn) => {
      const p = await queryOne<RowDataPacket & { daily_streak: number; last_daily_claim: Date | null }>(
        conn,
        'SELECT daily_streak, last_daily_claim FROM user_profiles WHERE user_id = ? FOR UPDATE',
        [userId],
      );
      if (!p) throw Errors.notFound('User');
      const last = p.last_daily_claim ? new Date(p.last_daily_claim).toISOString().slice(0, 10) : null;
      if (last === today()) throw new AppError('ALREADY_CLAIMED', 'Come back tomorrow for your next reward', 409);
      const streak = last === yesterday() ? p.daily_streak + 1 : 1;
      const amount = rewards[Math.min(streak, rewards.length) - 1];
      const tx = await wallet.credit(conn, {
        userId, type: 'daily_reward', amount, referenceType: 'daily', referenceId: today(), source: SYS.promotions, description: `Daily reward · day ${streak}`,
      });
      await execute(conn, 'INSERT INTO daily_reward_claims (user_id, claim_date, streak, amount, transaction_id) VALUES (?,?,?,?,?)', [userId, today(), streak, amount, tx.transactionId]);
      await execute(conn, 'UPDATE user_profiles SET daily_streak = ?, last_daily_claim = ? WHERE user_id = ?', [streak, today(), userId]);
      return { streak, amount, wallet: { available: tx.available, reserved: tx.reserved } };
    });
    realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
    await notifications.send(userId, { type: 'reward', title: `Daily reward: +${res.amount}`, body: `Day ${res.streak} streak`, dedupeKey: `daily:${today()}` });
    return { ...res, schedule: rewards };
  },

  async home(userId: number) {
    const [me, banners, announcements, featured, recent, notif] = await Promise.all([
      this.me(userId),
      query(
        pool,
        `SELECT id, title, subtitle, image_url, placement, link_type, link_value FROM banners WHERE status = 'active'
         AND (starts_at IS NULL OR starts_at <= UTC_TIMESTAMP(3)) AND (ends_at IS NULL OR ends_at > UTC_TIMESTAMP(3)) ORDER BY placement, sort_order`,
      ),
      query(
        pool,
        `SELECT id, title, body, level, created_at FROM announcements WHERE status = 'active' AND (starts_at IS NULL OR starts_at <= UTC_TIMESTAMP(3))
         AND (ends_at IS NULL OR ends_at > UTC_TIMESTAMP(3)) ORDER BY id DESC LIMIT 5`,
      ),
      query(
        pool,
        `SELECT id, name, banner_url, entry_fee, prize_pool, status, starts_at, registration_closes_at, participant_count, max_participants
         FROM tournaments WHERE deleted_at IS NULL AND status IN ('scheduled','registration_open','registration_closed','in_progress')
         ORDER BY is_featured DESC, starts_at LIMIT 5`,
      ),
      query(
        pool,
        `SELECT m.id, IF(m.mode = 'bot', 'practice', m.mode) mode, m.player_count, m.ended_at, mp.final_rank, mp.reward, mc.name category_name
         FROM match_players mp JOIN matches m ON m.id = mp.match_id LEFT JOIN match_categories mc ON mc.id = m.category_id
         WHERE mp.user_id = ? AND m.status = 'completed' ORDER BY mp.id DESC LIMIT 5`,
        [userId],
      ),
      queryOne<RowDataPacket & { n: number }>(pool, 'SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL', [userId]),
    ]);
    const rewards = await settings.get('wallet.daily_rewards');
    const nextStreak = me.daily.claimedToday ? me.daily.streak : me.daily.streak + 1;
    return {
      me,
      banners,
      announcements,
      featuredTournaments: featured,
      recentMatches: recent,
      unreadNotifications: Number(notif?.n ?? 0),
      dailyReward: { claimedToday: Boolean(me.daily.claimedToday), streak: me.daily.streak, nextAmount: rewards[Math.min(Math.max(nextStreak, 1), rewards.length) - 1], schedule: rewards },
    };
  },
};
