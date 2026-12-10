import type { RowDataPacket } from 'mysql2/promise';
import { ServerEvents } from '@ludo/engine';
import { logger } from '../config/logger';
import { execute, pool, query, queryOne, withTransaction } from '../database/pool';
import { enqueue } from '../queues/queues';
import { keys, redis, withLock } from '../redis/client';
import { realtime } from '../sockets/realtime';
import { AppError } from '../utils/errors';
import { uuid } from '../utils/crypto';
import { wallet } from '../wallet/wallet.service';
import { bots } from '../bots/bot.service';
import { settings } from '../services/settings.service';
import { categories, type CategoryRow } from '../matches/category.service';
import { matches } from '../matches/match.service';
import { runtime } from '../matches/match.runtime';

interface TicketRow extends RowDataPacket {
  id: string;
  user_id: number;
  category_id: number;
  status: 'queued' | 'matched' | 'cancelled' | 'expired';
  reserved_amount: number;
  match_id: string | null;
  created_at: Date;
}

function rewardsOf(c: CategoryRow) {
  const r = [{ rank: 1, amount: Number(c.winner_reward) }];
  if (c.player_count === 4 && Number(c.runner_up_reward) > 0) r.push({ rank: 2, amount: Number(c.runner_up_reward) });
  return r;
}

/**
 * Starting a new game takes the player out of whatever they were doing: their current match is forfeited
 * (or, if they were already out, they stop watching it) and any open search is cancelled with a refund.
 */
async function prepareToPlay(userId: number, categoryId?: number) {
  if (await settings.get('platform.maintenance_mode')) throw new AppError('MAINTENANCE', await settings.get('platform.maintenance_message'), 503);
  const queued = await queryOne<TicketRow>(pool, "SELECT id, category_id FROM matchmaking_tickets WHERE user_id = ? AND status = 'queued' LIMIT 1", [userId]);
  // A repeat tap on the table already being searched is not a switch.
  if (queued && categoryId !== undefined && queued.category_id === categoryId) {
    throw new AppError('ALREADY_QUEUED', 'You are already searching for this table', 409, { ticketId: queued.id });
  }
  const evicted = await runtime.evict(userId);
  if (evicted) logger.info({ userId, matchId: evicted }, 'player left previous match to start a new one');
  if (queued) await matchmaking.cancel(userId);
}

/** One "start playing" at a time per player, so switching games can't interleave with itself. */
const playLock = <T>(userId: number, fn: () => Promise<T>) => withLock(keys.userPlayLock(userId), fn, { ttlMs: 15000, waitMs: 10000 });

/** Creates a ticket and reserves the entry fee atomically. */
async function createTicket(userId: number, c: CategoryRow) {
  const ticketId = uuid();
  await withTransaction(async (conn) => {
    // Lock the user's wallet first so two concurrent joins for the same user serialise here.
    await query(conn, 'SELECT user_id FROM user_wallets WHERE user_id = ? FOR UPDATE', [userId]);
    const dup = await queryOne(conn, "SELECT id FROM matchmaking_tickets WHERE user_id = ? AND status = 'queued' LIMIT 1", [userId]);
    if (dup) throw new AppError('ALREADY_QUEUED', 'You are already searching for a match', 409);
    await execute(conn, "INSERT INTO matchmaking_tickets (id, user_id, category_id, status, reserved_amount) VALUES (?,?,?, 'queued', ?)", [
      ticketId, userId, c.id, c.entry_fee,
    ]);
    if (Number(c.entry_fee) > 0) {
      await wallet.reserve(conn, {
        userId, type: 'match_entry_reserve', amount: Number(c.entry_fee), referenceType: 'mm_ticket', referenceId: ticketId,
        description: `Entry hold · ${c.name}`, actor: { type: 'user', id: userId },
      });
    }
  });
  return ticketId;
}

/** Ends a queued ticket (cancelled/expired) and releases its hold. Returns false if it was already matched. */
async function closeTicket(ticketId: string, status: 'cancelled' | 'expired', reason: string) {
  return withTransaction(async (conn) => {
    const t = await queryOne<TicketRow>(conn, 'SELECT * FROM matchmaking_tickets WHERE id = ? FOR UPDATE', [ticketId]);
    if (!t || t.status !== 'queued') return { closed: false, ticket: t };
    await execute(conn, 'UPDATE matchmaking_tickets SET status = ? WHERE id = ?', [status, ticketId]);
    if (Number(t.reserved_amount) > 0) {
      await wallet.release(conn, {
        userId: t.user_id, type: 'match_entry_release', amount: Number(t.reserved_amount), referenceType: 'mm_ticket', referenceId: ticketId,
        description: `Refund · ${reason}`,
      });
    }
    return { closed: true, ticket: t };
  });
}

async function notifyStatus(userId: number, data: Record<string, unknown>) {
  realtime.toUser(userId, ServerEvents.MatchmakingStatus, data);
}

export const matchmaking = {
  async join(userId: number, categoryId: number) {
    const c = await categories.getActive(categoryId, 'classic');
    const ticketId = await playLock(userId, async () => {
      await prepareToPlay(userId, c.id);
      return createTicket(userId, c);
    });
    await redis.zadd(keys.mmQueue(c.id), Date.now(), ticketId);
    await redis.set(keys.userTicket(userId), ticketId, 'EX', 3600);
    await enqueue('matchmaking.ticket-timeout', { ticketId, categoryId: c.id }, { delayMs: c.matchmaking_timeout_seconds * 1000, jobId: `mmto_${ticketId}`, durable: true });
    const w = await wallet.get(pool, userId);
    realtime.toUser(userId, ServerEvents.WalletUpdated, w);
    await this.tryForm(c.id).catch((err) => logger.error({ err, categoryId }, 'matchmaking attempt failed'));
    return this.status(userId, ticketId);
  },

  /** Forms as many full matches as the queue allows; with `forceTicketId`, fills that ticket's match with bots. */
  async tryForm(categoryId: number, forceTicketId?: string) {
    const c = await categories.get(categoryId);
    return withLock(keys.mmLock(categoryId), async () => {
      const ids = await redis.zrange(keys.mmQueue(categoryId), 0, -1);
      if (!ids.length) return;
      const rows = await query<TicketRow>(pool, 'SELECT * FROM matchmaking_tickets WHERE id IN (?)', [ids]);
      const stale = rows.filter((r) => r.status !== 'queued').map((r) => r.id);
      const missing = ids.filter((id) => !rows.some((r) => r.id === id));
      if (stale.length || missing.length) await redis.zrem(keys.mmQueue(categoryId), ...stale, ...missing);
      let queue = ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is TicketRow => Boolean(r) && r!.status === 'queued');
      // one ticket per user per match (defensive; join already enforces one queued ticket per user)
      const seen = new Set<number>();
      queue = queue.filter((t) => (seen.has(t.user_id) ? false : (seen.add(t.user_id), true)));

      while (queue.length >= c.player_count) {
        const group = queue.splice(0, c.player_count);
        await this.formMatch(c, group, 0);
      }
      if (forceTicketId && queue.some((t) => t.id === forceTicketId)) {
        const forced = queue.find((t) => t.id === forceTicketId)!;
        const others = queue.filter((t) => t.id !== forceTicketId).slice(0, c.player_count - 1);
        const group = [forced, ...others];
        if (c.status === 'active' && c.bot_fill_enabled && group.length >= c.min_human_players) {
          await this.formMatch(c, group, c.player_count - group.length);
        } else {
          await redis.zrem(keys.mmQueue(categoryId), forced.id);
          const { closed } = await closeTicket(forced.id, 'expired', 'no opponents found');
          if (closed) {
            await redis.del(keys.userTicket(forced.user_id));
            await notifyStatus(forced.user_id, { status: 'expired', ticketId: forced.id, message: 'No opponents found. Your entry points were returned.' });
            realtime.toUser(forced.user_id, ServerEvents.WalletUpdated, await wallet.get(pool, forced.user_id));
          }
        }
      }
    });
  },

  async formMatch(c: CategoryRow, tickets: TicketRow[], botCount: number) {
    await redis.zrem(keys.mmQueue(c.id), ...tickets.map((t) => t.id));
    try {
      const botRows = botCount > 0 ? await bots.pick(botCount, { difficulty: c.bot_difficulty }) : [];
      await matches.create({
        mode: 'classic', categoryId: c.id, categoryName: c.name,
        humans: tickets.map((t) => ({ userId: t.user_id, ticketId: t.id })),
        bots: botRows.map((bot) => ({ bot })),
        entryFee: Number(c.entry_fee), rewards: rewardsOf(c), rulesOverride: c.rules_override as never,
        turnTimeoutSeconds: c.turn_timeout_seconds, maxDurationSeconds: c.max_duration_seconds,
      });
    } catch (err) {
      logger.error({ err, categoryId: c.id }, 'failed to form match; refunding tickets');
      for (const t of tickets) {
        const { closed } = await closeTicket(t.id, 'expired', 'match could not be created');
        if (closed) {
          await redis.del(keys.userTicket(t.user_id));
          await notifyStatus(t.user_id, { status: 'failed', ticketId: t.id, message: 'Could not start the match. Your points were returned.' });
          realtime.toUser(t.user_id, ServerEvents.WalletUpdated, await wallet.get(pool, t.user_id));
        }
      }
    }
  },

  async handleTimeout(ticketId: string, categoryId: number) {
    const t = await queryOne<TicketRow>(pool, 'SELECT status FROM matchmaking_tickets WHERE id = ?', [ticketId]);
    if (!t || t.status !== 'queued') return;
    await this.tryForm(categoryId, ticketId);
  },

  async cancel(userId: number) {
    const t = await queryOne<TicketRow>(pool, "SELECT * FROM matchmaking_tickets WHERE user_id = ? AND status = 'queued' ORDER BY created_at DESC LIMIT 1", [userId]);
    if (!t) return this.status(userId);
    await withLock(keys.mmLock(t.category_id), async () => {
      await redis.zrem(keys.mmQueue(t.category_id), t.id);
      await closeTicket(t.id, 'cancelled', 'search cancelled');
    });
    await redis.del(keys.userTicket(userId));
    realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
    return this.status(userId, t.id);
  },

  async status(userId: number, ticketId?: string) {
    const t = ticketId
      ? await queryOne<TicketRow>(pool, 'SELECT * FROM matchmaking_tickets WHERE id = ? AND user_id = ?', [ticketId, userId])
      : await queryOne<TicketRow>(pool, 'SELECT * FROM matchmaking_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', [userId]);
    if (!t) return { status: 'idle' as const };
    const c = await categories.get(t.category_id);
    const waiting = t.status === 'queued' ? await redis.zcard(keys.mmQueue(t.category_id)) : 0;
    return {
      status: t.status,
      ticketId: t.id,
      matchId: t.match_id,
      categoryId: t.category_id,
      playerCount: c.player_count,
      playersWaiting: waiting,
      startedAt: t.created_at,
      timeoutAt: new Date(new Date(t.created_at).getTime() + c.matchmaking_timeout_seconds * 1000),
    };
  },

  /** Practice: instant match against computer opponents. Always free and never pays out. */
  async startPractice(userId: number, categoryId: number) {
    const c = { ...(await categories.getActive(categoryId, 'bot')), entry_fee: 0 };
    return playLock(userId, async () => {
      await prepareToPlay(userId);
      const ticketId = await createTicket(userId, c);
      try {
        const botRows = await bots.pick(c.player_count - 1, { difficulty: c.bot_difficulty });
        const rt = await matches.create({
          mode: 'bot', categoryId: c.id, categoryName: c.name, humans: [{ userId, ticketId }], bots: botRows.map((bot) => ({ bot })),
          entryFee: 0, rewards: [], rulesOverride: c.rules_override as never, startDelayMs: 2500,
          turnTimeoutSeconds: c.turn_timeout_seconds, maxDurationSeconds: c.max_duration_seconds,
        });
        realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
        return { matchId: rt.matchId };
      } catch (err) {
        await closeTicket(ticketId, 'expired', 'match could not be created');
        throw err;
      }
    });
  },
};
