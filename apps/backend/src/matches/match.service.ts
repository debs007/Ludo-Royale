import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ServerEvents, colorsForPlayerCount, createGame, toPublicMode, type MatchMode, type RulesConfig } from '@ludo/engine';
import { logger } from '../config/logger';
import { execute, pool, query, queryOne, withTransaction } from '../database/pool';
import { enqueue } from '../queues/queues';
import { keys, redis } from '../redis/client';
import { realtime } from '../sockets/realtime';
import { Errors } from '../utils/errors';
import { secureShuffle, uuid } from '../utils/crypto';
import { SYS, wallet } from '../wallet/wallet.service';
import { botProfile, bots, type BotRow } from '../bots/bot.service';
import { notifications } from '../services/notification.service';
import { settings } from '../services/settings.service';
import { leaderboard } from '../services/leaderboard.service';
import { loadRuntime, saveRuntime, snapshotFor, writeSnapshot } from './match.store';
import { runtime, setFinishHandler } from './match.runtime';
import type { MatchRuntime, RuntimeConfig, SeatRuntime } from './match.types';

export interface HumanEntry {
  userId: number;
  ticketId: string | null;
  tournamentParticipantId?: number | null;
}
export interface BotEntry {
  bot: BotRow;
  tournamentParticipantId?: number | null;
}

export interface CreateMatchInput {
  mode: MatchMode;
  categoryId: number | null;
  categoryName: string | null;
  tournamentMatchId?: number | null;
  humans: HumanEntry[];
  bots: BotEntry[];
  entryFee: number;
  rewards: { rank: number; amount: number }[];
  rulesOverride?: Partial<RulesConfig> | null;
  startDelayMs?: number;
  turnTimeoutSeconds?: number | null;
  maxDurationSeconds: number;
}

/** Hook for the tournament module (set at startup to avoid circular imports). */
let tournamentResultHandler: ((tournamentMatchId: number, rt: MatchRuntime) => Promise<void>) | null = null;
export function setTournamentResultHandler(fn: typeof tournamentResultHandler) {
  tournamentResultHandler = fn;
}

async function runtimeConfig(turnTimeoutSeconds: number | null | undefined, maxDurationSeconds: number): Promise<RuntimeConfig> {
  const [turn, maxMissed, botDelay, snapEvery, anim] = await Promise.all([
    settings.get('game.turn_timeout_seconds'),
    settings.get('game.max_missed_turns'),
    settings.get('game.bot_move_delay_ms'),
    settings.get('game.snapshot_every_versions'),
    settings.get('game.animation'),
  ]);
  return {
    turnTimeoutMs: (turnTimeoutSeconds ?? turn) * 1000,
    maxMissedTurns: maxMissed,
    botDelayMs: [botDelay[0], botDelay[1]],
    maxDurationMs: maxDurationSeconds * 1000,
    snapshotEvery: snapEvery,
    tokenStepMs: anim.tokenStepMs,
    diceRollMs: anim.diceRollMs,
  };
}

export const matches = {
  /**
   * Creates the match row, seats, Redis runtime state and the start job, then notifies players.
   * Matchmaking tickets must already hold the entry reservation; they are marked matched atomically here.
   */
  async create(input: CreateMatchInput, conn?: PoolConnection) {
    const playerCount = input.humans.length + input.bots.length;
    const colors = colorsForPlayerCount(playerCount);
    const rules = await settings.rules(input.rulesOverride);
    const config = await runtimeConfig(input.turnTimeoutSeconds, input.maxDurationSeconds);
    const matchId = uuid();
    const humanIds = input.humans.map((h) => h.userId);
    const profiles = humanIds.length
      ? await query<RowDataPacket & { user_id: number; display_name: string; avatar_url: string | null }>(
          pool,
          'SELECT user_id, display_name, avatar_url FROM user_profiles WHERE user_id IN (?)',
          [humanIds],
        )
      : [];
    const participants = secureShuffle<{ kind: 'human'; h: HumanEntry } | { kind: 'bot'; b: BotEntry }>([
      ...input.humans.map((h) => ({ kind: 'human' as const, h })),
      ...input.bots.map((b) => ({ kind: 'bot' as const, b })),
    ]);
    const seats: SeatRuntime[] = participants.map((p, seat) => {
      if (p.kind === 'human') {
        const prof = profiles.find((x) => x.user_id === p.h.userId);
        return {
          seat, color: colors[seat], userId: p.h.userId, botId: null, isBot: false,
          displayName: prof?.display_name ?? 'Player', avatarUrl: prof?.avatar_url ?? null,
          botProfile: { potency: 60, style: 'balanced' }, connected: false, everConnected: false, ready: false,
          missedTurns: 0, captures: 0, disconnectedAt: null, ticketId: p.h.ticketId, tournamentParticipantId: p.h.tournamentParticipantId ?? null,
        };
      }
      return {
        seat, color: colors[seat], userId: null, botId: p.b.bot.id, isBot: true,
        displayName: p.b.bot.name, avatarUrl: p.b.bot.avatar_url, botProfile: botProfile(p.b.bot),
        connected: true, everConnected: true, ready: true, missedTurns: 0, captures: 0, disconnectedAt: null, ticketId: null,
        tournamentParticipantId: p.b.tournamentParticipantId ?? null,
      };
    });
    const startDelay = input.startDelayMs ?? (await settings.get('game.match_start_delay_seconds')) * 1000;
    const now = Date.now();
    const rt: MatchRuntime = {
      matchId, mode: input.mode, status: 'waiting', categoryId: input.categoryId, categoryName: input.categoryName,
      tournamentMatchId: input.tournamentMatchId ?? null, entryFee: input.entryFee,
      prizePool: input.rewards.reduce((s, r) => s + r.amount, 0), rewards: input.rewards,
      seats, game: createGame(colors, rules), config, turnDeadline: null, startsAt: now + startDelay, startedAt: null,
      endReason: null, recentActionIds: [], createdAt: now,
    };

    const write = async (c: PoolConnection) => {
      await execute(
        c,
        `INSERT INTO matches (id, mode, category_id, tournament_match_id, status, player_count, entry_fee, prize_pool, rules, starts_at)
         VALUES (?,?,?,?, 'waiting', ?,?,?, CAST(? AS JSON), FROM_UNIXTIME(? / 1000))`,
        [matchId, input.mode, input.categoryId, input.tournamentMatchId ?? null, playerCount, input.entryFee, rt.prizePool, JSON.stringify(rules), rt.startsAt],
      );
      for (const s of seats) {
        await execute(
          c,
          `INSERT INTO match_players (match_id, seat, color, user_id, bot_id, is_bot, ticket_id, tournament_participant_id, entry_fee, status)
           VALUES (?,?,?,?,?,?,?,?,?, 'joined')`,
          [matchId, s.seat, s.color, s.userId, s.botId, s.isBot ? 1 : 0, s.ticketId, s.tournamentParticipantId, s.isBot ? 0 : input.entryFee],
        );
      }
      const ticketIds = input.humans.map((h) => h.ticketId).filter((t): t is string => Boolean(t));
      if (ticketIds.length) {
        const r = await execute(c, "UPDATE matchmaking_tickets SET status = 'matched', match_id = ? WHERE id IN (?) AND status = 'queued'", [matchId, ticketIds]);
        if (r.affectedRows !== ticketIds.length) throw Errors.conflict('TICKET_STATE_CHANGED', 'A matchmaking ticket was cancelled while forming the match');
      }
    };
    if (conn) await write(conn);
    else await withTransaction(write);

    await saveRuntime(rt);
    await writeSnapshot(rt);
    for (const s of seats) {
      if (s.userId === null) continue;
      // Matchmaking/practice already evicted the player from any other game. A scheduled tournament match
      // doesn't evict: it becomes the active match only if the player isn't busy in another live game
      // (opening it later does the switch, see the socket join handler).
      if (input.mode === 'tournament') await claimPointerIfFree(s.userId, matchId);
      else await redis.set(keys.userActiveMatch(s.userId), matchId, 'EX', 6 * 3600);
      await redis.del(keys.userTicket(s.userId));
      realtime.joinUserToMatch(s.userId, matchId);
      realtime.toUser(s.userId, ServerEvents.MatchCreated, snapshotFor(rt, s.userId), matchId);
    }
    await enqueue('match.start', { matchId }, { delayMs: startDelay, jobId: `start_${matchId}`, durable: input.mode === 'tournament' });
    for (const s of seats) {
      if (s.userId !== null && input.mode !== 'bot') {
        await notifications.send(s.userId, {
          type: input.mode === 'tournament' ? 'tournament_match_ready' : 'match_found',
          title: input.mode === 'tournament' ? 'Your tournament match is ready' : 'Match found!',
          body: input.mode === 'tournament' ? `Join within ${Math.round(startDelay / 1000)} seconds or you forfeit.` : `${playerCount}-player match is starting.`,
          data: { matchId },
          dedupeKey: `match:${matchId}`,
          push: input.mode === 'tournament',
        });
      }
    }
    logger.info({ matchId, mode: input.mode, humans: humanIds.length, bots: input.bots.length }, 'match created');
    return rt;
  },

  /**
   * Settles a finished match exactly once: captures entry holds, pays rewards, balances the match pool
   * (commission or house subsidy), updates stats. Safe to call repeatedly (row lock + settlement_status).
   */
  async settle(matchId: string) {
    const rt = await loadRuntime(matchId);
    if (!rt) throw Errors.notFound('Match runtime');
    if (rt.game.phase !== 'finished') return null;
    const rankings = rt.game.rankings;
    // Practice is free and pure practice: no coins, no stats, no leaderboard.
    const practice = rt.mode === 'bot';
    const payouts: { seat: number; userId: number | null; amount: number }[] = rankings.map((seat, i) => ({
      seat,
      userId: rt.seats[seat].userId,
      amount: practice ? 0 : (rt.rewards.find((r) => r.rank === i + 1)?.amount ?? 0),
    }));

    const settled = await withTransaction(async (conn) => {
      const m = await queryOne<RowDataPacket & { settlement_status: string }>(conn, 'SELECT settlement_status FROM matches WHERE id = ? FOR UPDATE', [matchId]);
      if (!m) throw Errors.notFound('Match');
      if (m.settlement_status !== 'pending') return false;

      let collected = 0;
      let paid = 0;
      for (const s of rt.seats) {
        if (s.isBot || !s.ticketId || rt.entryFee <= 0) continue;
        await wallet.capture(conn, {
          userId: s.userId!, type: 'match_entry_capture', amount: rt.entryFee, referenceType: 'mm_ticket', referenceId: s.ticketId,
          matchId, sink: SYS.matchPool, description: `Entry fee · ${rt.categoryName ?? 'Match'}`,
        });
        collected += rt.entryFee;
      }
      for (const p of payouts) {
        if (p.amount <= 0 || p.userId === null) continue;
        await wallet.credit(conn, {
          userId: p.userId, type: 'match_reward', amount: p.amount, referenceType: 'match_seat', referenceId: `${matchId}:${p.seat}`,
          matchId, source: SYS.matchPool, description: `Match reward · ${rt.categoryName ?? 'Match'}`,
        });
        paid += p.amount;
      }
      if (collected > paid) {
        await wallet.systemTransfer(conn, { type: 'match_commission', amount: collected - paid, from: SYS.matchPool, to: SYS.commission, referenceType: 'match', referenceId: matchId, matchId });
      } else if (paid > collected) {
        await wallet.systemTransfer(conn, { type: 'match_subsidy', amount: paid - collected, from: SYS.houseSubsidy, to: SYS.matchPool, referenceType: 'match', referenceId: matchId, matchId });
      }

      for (let i = 0; i < rankings.length; i++) {
        const s = rt.seats[rankings[i]];
        const gp = rt.game.players[s.seat];
        const reward = payouts[i].userId === null ? 0 : payouts[i].amount;
        await execute(
          conn,
          `UPDATE match_players SET final_rank = ?, reward = ?, captures = ?, tokens_finished = ?, missed_turns = ?, bot_takeover = ?,
             status = ?, left_at = UTC_TIMESTAMP(3) WHERE match_id = ? AND seat = ?`,
          [i + 1, reward, s.captures, gp.tokens.filter((t) => t === 56).length, s.missedTurns, 0, gp.active ? 'finished' : 'forfeited', matchId, s.seat],
        );
        if (s.userId !== null && !practice) {
          const won = i === 0;
          await execute(
            conn,
            `UPDATE user_profiles SET total_matches = total_matches + 1, wins = wins + ?, losses = losses + ?,
               total_points_earned = total_points_earned + ?, total_points_spent = total_points_spent + ?, captures = captures + ? WHERE user_id = ?`,
            [won ? 1 : 0, won ? 0 : 1, reward, s.ticketId ? rt.entryFee : 0, s.captures, s.userId],
          );
        }
      }
      await bots.recordResults(
        conn,
        rt.seats.filter((s) => s.isBot).map((s) => ({ botId: s.botId!, won: rankings[0] === s.seat, captures: s.captures })),
      );
      const winner = rt.seats[rankings[0]];
      await execute(
        conn,
        `UPDATE matches SET status = 'completed', winner_seat = ?, winner_user_id = ?, winner_bot_id = ?, end_reason = ?, state_version = ?,
           ended_at = UTC_TIMESTAMP(3), settled_at = UTC_TIMESTAMP(3), settlement_status = 'settled' WHERE id = ?`,
        [winner.seat, winner.userId, winner.botId, rt.endReason ?? 'finished', rt.game.version, matchId],
      );
      return true;
    });
    if (!settled) return null;

    await writeSnapshot(rt).catch(() => undefined);
    await runtime.clearUserPointers(rt);
    const result = { winnerSeat: rankings[0], rankings, rewards: payouts.map((p) => ({ seat: p.seat, amount: p.amount })), reason: rt.endReason ?? 'finished' };
    // Also to personal rooms: players who already left the match room still get their result.
    const humanIds = rt.seats.filter((s) => s.userId !== null).map((s) => s.userId!);
    realtime.toMatchAndUsers(matchId, humanIds, ServerEvents.MatchCompleted, result, rt.game.version);
    for (const s of rt.seats) {
      if (s.userId === null) continue;
      const w = await wallet.get(pool, s.userId);
      realtime.toUser(s.userId, ServerEvents.WalletUpdated, w);
      const rank = rankings.indexOf(s.seat) + 1;
      const reward = payouts.find((p) => p.seat === s.seat)?.amount ?? 0;
      if (rt.mode === 'classic') {
        await leaderboard.recordMatch(s.userId, rank === 1, reward);
        await notifications.send(s.userId, {
          type: reward > 0 ? 'reward' : 'match_result',
          title: rank === 1 ? 'You won! 🏆' : `You finished #${rank}`,
          body: reward > 0 ? `+${reward} points added to your wallet` : 'Better luck next time!',
          data: { matchId, rank, reward },
          dedupeKey: `result:${matchId}`,
        });
      }
    }
    if (rt.tournamentMatchId && tournamentResultHandler) {
      try {
        await tournamentResultHandler(rt.tournamentMatchId, rt);
      } catch (err) {
        logger.error({ err, matchId }, 'tournament progression failed; recovery sweep will retry');
      }
    }
    logger.info({ matchId, winnerSeat: rankings[0] }, 'match settled');
    return result;
  },

  /** Cancels a match that cannot continue and refunds every entry hold (idempotent). */
  async cancelAndRefund(matchId: string, reason: string) {
    await runtime.terminate(matchId, 'cancelled').catch(() => undefined);
    const refunded = await withTransaction(async (conn) => {
      const m = await queryOne<RowDataPacket & { settlement_status: string }>(conn, 'SELECT settlement_status FROM matches WHERE id = ? FOR UPDATE', [matchId]);
      if (!m) throw Errors.notFound('Match');
      if (m.settlement_status !== 'pending') return [];
      const players = await query<RowDataPacket & { user_id: number; ticket_id: string; entry_fee: number }>(
        conn,
        'SELECT user_id, ticket_id, entry_fee FROM match_players WHERE match_id = ? AND is_bot = 0 AND ticket_id IS NOT NULL',
        [matchId],
      );
      for (const p of players) {
        if (p.entry_fee > 0) {
          await wallet.release(conn, {
            userId: p.user_id, type: 'match_entry_release', amount: Number(p.entry_fee), referenceType: 'mm_ticket', referenceId: p.ticket_id,
            matchId, description: `Refund · match cancelled (${reason})`,
          });
        }
      }
      await execute(conn, "UPDATE matches SET status = 'cancelled', end_reason = ?, ended_at = UTC_TIMESTAMP(3), settlement_status = 'refunded' WHERE id = ?", [reason.slice(0, 32), matchId]);
      return players.map((p) => p.user_id);
    });
    const rt = await loadRuntime(matchId);
    if (rt) await runtime.clearUserPointers(rt);
    realtime.toMatchAndUsers(matchId, refunded, ServerEvents.MatchCancelled, { reason });
    for (const userId of refunded) realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
    return { refundedUsers: refunded.length };
  },

  async activeMatchFor(userId: number) {
    const id = await redis.get(keys.userActiveMatch(userId));
    if (!id) return null;
    const rt = await loadRuntime(id);
    if (!rt || rt.status === 'completed' || rt.status === 'cancelled') {
      await redis.del(keys.userActiveMatch(userId));
      return null;
    }
    return snapshotFor(rt, userId);
  },

  async history(userId: number, limit = 20, beforeId?: number) {
    const rows = await query<RowDataPacket & { mode: MatchMode }>(
      pool,
      `SELECT mp.id cursor_id, m.id, m.mode, m.player_count, m.entry_fee, m.status, m.end_reason, m.started_at, m.ended_at,
              mc.name category_name, mp.final_rank, mp.reward, mp.color, mp.captures, (m.winner_user_id = ?) AS won
       FROM match_players mp JOIN matches m ON m.id = mp.match_id LEFT JOIN match_categories mc ON mc.id = m.category_id
       WHERE mp.user_id = ? AND m.status IN ('completed','cancelled','abandoned') ${beforeId ? 'AND mp.id < ?' : ''}
       ORDER BY mp.id DESC LIMIT ?`,
      beforeId ? [userId, userId, beforeId, limit] : [userId, userId, limit],
    );
    return rows.map((r) => ({ ...r, mode: toPublicMode(r.mode) }));
  },

  /** A finished match as a player sees it: the same shape for every seat (no ids or opponent type). */
  async playerSummary(matchId: string, userId: number) {
    const d = await this.detail(matchId);
    const ps = d.players as (RowDataPacket & { user_id: number | null; seat: number; color: string; display_name: string; avatar_url: string | null; final_rank: number | null; reward: number; captures: number; tokens_finished: number; status: string })[];
    if (!ps.some((p) => p.user_id === userId)) throw Errors.forbidden();
    const m = d.match as RowDataPacket & { mode: MatchMode };
    return {
      id: m.id, mode: toPublicMode(m.mode), status: m.status, categoryName: m.category_name, playerCount: m.player_count, entryFee: Number(m.entry_fee),
      prizePool: Number(m.prize_pool), winnerSeat: m.winner_seat, endReason: m.end_reason, startedAt: m.started_at, endedAt: m.ended_at,
      mySeat: ps.find((p) => p.user_id === userId)!.seat,
      players: ps.map((p) => ({ seat: p.seat, color: p.color, displayName: p.display_name, avatarUrl: p.avatar_url, finalRank: p.final_rank, reward: Number(p.reward), captures: p.captures, tokensFinished: p.tokens_finished, status: p.status })),
    };
  },

  async detail(matchId: string, withEvents = false) {
    const m = await queryOne(pool, 'SELECT m.*, mc.name category_name FROM matches m LEFT JOIN match_categories mc ON mc.id = m.category_id WHERE m.id = ?', [matchId]);
    if (!m) throw Errors.notFound('Match');
    const players = await query(
      pool,
      `SELECT mp.*, COALESCE(up.display_name, b.name) display_name, COALESCE(up.avatar_url, b.avatar_url) avatar_url
       FROM match_players mp LEFT JOIN user_profiles up ON up.user_id = mp.user_id LEFT JOIN bots b ON b.id = mp.bot_id
       WHERE mp.match_id = ? ORDER BY mp.seat`,
      [matchId],
    );
    const events = withEvents
      ? await query(pool, 'SELECT state_version, event_index, action_id, actor, seat, event_type, payload, created_at FROM match_events WHERE match_id = ? ORDER BY state_version, event_index LIMIT 5000', [matchId])
      : undefined;
    return { match: m, players, events };
  },
};

/** Sets the user's active-match pointer unless it points at another live game they are still playing in. */
async function claimPointerIfFree(userId: number, matchId: string) {
  const k = keys.userActiveMatch(userId);
  const cur = await redis.get(k);
  if (cur && cur !== matchId) {
    const other = await loadRuntime(cur);
    const seat = other?.seats.find((x) => x.userId === userId);
    const busy = other && seat && (other.status === 'waiting' || other.status === 'active') && other.game.players[seat.seat].active && other.game.phase !== 'finished';
    if (busy) return false;
  }
  await redis.set(k, matchId, 'EX', 6 * 3600);
  return true;
}

setFinishHandler(async (matchId) => {
  await matches.settle(matchId);
});
