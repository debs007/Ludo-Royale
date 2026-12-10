import {
  GameRuleError,
  ServerEvents,
  applyMove,
  applyRoll,
  chooseBotMove,
  forceFinish,
  forfeitPlayer,
  getLegalMoves,
  publicState,
  skipTurn,
  type GameEvent,
  type GameEventsPayload,
  type Transition,
} from '@ludo/engine';
import { randomInt } from 'node:crypto';
import { logger } from '../config/logger';
import { execute, pool } from '../database/pool';
import { enqueue } from '../queues/queues';
import { keys, redis, withLock } from '../redis/client';
import { realtime } from '../sockets/realtime';
import { AppError, Errors } from '../utils/errors';
import { rollDice } from '../utils/crypto';
import { security } from '../services/security.service';
import { loadRuntime, persistEvents, saveRuntime, snapshotFor, writeSnapshot } from './match.store';
import type { Actor, MatchRuntime, SeatRuntime } from './match.types';

interface Mutation {
  /** Engine events produced (empty for meta-only changes like connect/disconnect). */
  events: GameEvent[];
  actor: Actor;
  actionId: string | null;
  /** Extra socket events to broadcast after commit. */
  notices?: { event: (typeof ServerEvents)[keyof typeof ServerEvents]; data: unknown }[];
  /** Force (re)scheduling of turn jobs even without a version change (e.g. match start). */
  reschedule?: boolean;
  result?: unknown;
}

/** Hook set by match.service to settle finished matches (avoids a circular import). */
let onFinished: ((matchId: string) => Promise<void>) | null = null;
export function setFinishHandler(fn: (matchId: string) => Promise<void>) {
  onFinished = fn;
}

function toAppError(err: unknown): never {
  if (err instanceof GameRuleError) throw new AppError(err.code, err.message, 409);
  throw err;
}

function seatOfUser(rt: MatchRuntime, userId: number): SeatRuntime {
  const s = rt.seats.find((x) => x.userId === userId);
  if (!s) throw Errors.forbidden('You are not a player in this match');
  return s;
}

function apply(rt: MatchRuntime, t: Transition, events: GameEvent[]) {
  rt.game = t.state;
  events.push(...t.events);
  for (const e of t.events) {
    if (e.type === 'token_captured') rt.seats[e.bySeat].captures += 1;
  }
}

function botDelay(rt: MatchRuntime, events: GameEvent[]) {
  const [min, max] = rt.config.botDelayMs;
  // Let the client finish animating the previous move before the bot acts.
  const moved = events.find((e) => e.type === 'token_moved') as Extract<GameEvent, { type: 'token_moved' }> | undefined;
  const animation = moved ? moved.path.length * rt.config.tokenStepMs : 0;
  const rolled = events.some((e) => e.type === 'dice_rolled') ? (rt.config.diceRollMs ?? 900) : 0;
  return randomInt(min, Math.max(min + 1, max)) + animation + rolled;
}

/** Schedule turn timeout + bot action for the current state version (jobs no-op if the version moved on). */
async function scheduleTurnJobs(rt: MatchRuntime, events: GameEvent[], unique = '') {
  if (rt.status !== 'active' || rt.game.phase === 'finished') {
    rt.turnDeadline = null;
    return;
  }
  const v = rt.game.version;
  const seat = rt.seats[rt.game.currentSeat];
  const auto = seat.isBot;
  const animation = events.reduce((ms, e) => (e.type === 'token_moved' ? ms + e.path.length * rt.config.tokenStepMs : ms), 0);
  rt.turnDeadline = Date.now() + rt.config.turnTimeoutMs + animation;
  await enqueue('match.turn-timeout', { matchId: rt.matchId, version: v }, { delayMs: rt.turnDeadline - Date.now(), jobId: `tt_${rt.matchId}_${v}${unique}` });
  if (auto) await enqueue('match.bot-action', { matchId: rt.matchId, version: v }, { delayMs: botDelay(rt, events), jobId: `bot_${rt.matchId}_${v}${unique}`, priority: 1 });
}

/**
 * Serialised mutation of one match: lock → load → mutate → persist → unlock → broadcast.
 * All state changes from sockets, workers and timers go through here, on any node.
 */
async function mutate(matchId: string, fn: (rt: MatchRuntime) => Promise<Mutation | null> | Mutation | null) {
  let finished = false;
  let out: { rt: MatchRuntime; m: Mutation } | null = null;
  await withLock(keys.matchLock(matchId), async () => {
    const rt = await loadRuntime(matchId);
    if (!rt) throw Errors.notFound('Match');
    const before = rt.game.version;
    const m = await fn(rt);
    if (!m) return;
    // No human left in the game (everyone forfeited): end it instead of letting bots play on unwatched.
    if (rt.status === 'active' && rt.game.phase !== 'finished' && !rt.seats.some((s) => !s.isBot && rt.game.players[s.seat].active)) {
      apply(rt, forceFinish(rt.game), m.events);
      rt.endReason = 'abandoned';
    }
    const changed = rt.game.version !== before;
    if (m.actionId) {
      rt.recentActionIds.push(m.actionId);
      if (rt.recentActionIds.length > 64) rt.recentActionIds.splice(0, rt.recentActionIds.length - 64);
    }
    if (changed && rt.game.phase === 'finished' && rt.status === 'active') {
      rt.status = 'completed';
      rt.endReason ??= 'finished';
      rt.turnDeadline = null;
      finished = true;
    }
    if (changed || m.reschedule) await scheduleTurnJobs(rt, m.events, m.reschedule && !changed ? `_r${Date.now()}` : '');
    await saveRuntime(rt);
    if (changed) {
      await persistEvents(matchId, rt.game.version, m.events, m.actor, m.actionId);
      if (finished || rt.game.version % rt.config.snapshotEvery === 0) await writeSnapshot(rt);
      await execute(pool, 'UPDATE matches SET state_version = ? WHERE id = ?', [rt.game.version, matchId]);
    }
    out = { rt, m };
  });
  if (!out) return null;
  const { rt, m } = out as { rt: MatchRuntime; m: Mutation };
  if (m.events.length) {
    const payload: GameEventsPayload = { events: m.events, game: publicState(rt.game), turnDeadline: rt.turnDeadline, actionId: m.actionId };
    realtime.toMatch(matchId, ServerEvents.GameEvents, payload, rt.game.version);
    // Granular events for clients that prefer them (dice/turn/move/capture), all with the same version.
    for (const e of m.events) {
      if (e.type === 'dice_rolled') realtime.toMatch(matchId, ServerEvents.DiceResult, e, rt.game.version);
      else if (e.type === 'token_moved') realtime.toMatch(matchId, ServerEvents.TokenMoved, e, rt.game.version);
      else if (e.type === 'token_captured') realtime.toMatch(matchId, ServerEvents.TokenCaptured, e, rt.game.version);
      else if (e.type === 'turn_changed') realtime.toMatch(matchId, ServerEvents.TurnChanged, { ...e, deadline: rt.turnDeadline }, rt.game.version);
    }
  }
  for (const n of m.notices ?? []) realtime.toMatch(matchId, n.event, n.data, rt.game.version);
  if (finished && onFinished) {
    // Settle without holding up the ack of the final move; failures go to a durable retry job,
    // and the recovery sweep settles anything still pending.
    void onFinished(matchId).catch(async (err) => {
      logger.error({ err, matchId }, 'settlement failed, queued for retry');
      await enqueue('match.settle', { matchId }, { jobId: `settle_${matchId}`, durable: true, delayMs: 2000 }).catch((e) => logger.error({ err: e, matchId }, 'could not queue settlement retry'));
    });
  }
  return { rt, result: m.result };
}

function guardAction(rt: MatchRuntime, actionId: string, stateVersion: number | undefined) {
  if (rt.recentActionIds.includes(actionId)) return 'duplicate' as const;
  if (rt.status !== 'active') throw new AppError('MATCH_NOT_ACTIVE', rt.status === 'waiting' ? 'The match has not started yet' : 'The match is over', 409);
  if (stateVersion !== undefined && stateVersion !== rt.game.version) {
    throw new AppError('STALE_STATE', 'Your game view is out of date; resyncing', 409, { currentVersion: rt.game.version });
  }
  return 'ok' as const;
}

export const runtime = {
  get: loadRuntime,

  async snapshot(matchId: string, userId: number | null) {
    const rt = await loadRuntime(matchId);
    if (!rt) throw Errors.notFound('Match');
    return snapshotFor(rt, userId);
  },

  async roll(matchId: string, userId: number, actionId: string, stateVersion?: number) {
    try {
      return await mutate(matchId, (rt) => {
        if (guardAction(rt, actionId, stateVersion) === 'duplicate') return { events: [], actor: { type: 'user', userId }, actionId: null, result: { duplicate: true } };
        const seat = seatOfUser(rt, userId);
        const events: GameEvent[] = [];
        try {
          apply(rt, applyRoll(rt.game, seat.seat, rollDice()), events);
        } catch (e) {
          toAppError(e);
        }
        seat.connected = true;
        const dice = events.find((e) => e.type === 'dice_rolled') as { value: number };
        return { events, actor: { type: 'user', userId }, actionId, result: { value: dice.value, legalMoves: getLegalMoves(rt.game, seat.seat).map((m) => m.tokenIndex) } };
      });
    } catch (e) {
      await security.recordInvalidAction(userId, matchId, e);
      throw e;
    }
  },

  async move(matchId: string, userId: number, tokenIndex: number, actionId: string, stateVersion?: number) {
    try {
      return await mutate(matchId, (rt) => {
        if (guardAction(rt, actionId, stateVersion) === 'duplicate') return { events: [], actor: { type: 'user', userId }, actionId: null, result: { duplicate: true } };
        const seat = seatOfUser(rt, userId);
        if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex >= rt.game.rules.tokensPerPlayer) throw new AppError('ILLEGAL_MOVE', 'Invalid token', 409);
        const events: GameEvent[] = [];
        try {
          apply(rt, applyMove(rt.game, seat.seat, tokenIndex), events);
        } catch (e) {
          toAppError(e);
        }
        seat.connected = true;
        return { events, actor: { type: 'user', userId }, actionId, result: { ok: true } };
      });
    } catch (e) {
      await security.recordInvalidAction(userId, matchId, e);
      throw e;
    }
  },

  async setReady(matchId: string, userId: number) {
    const res = await mutate(matchId, (rt) => {
      const seat = seatOfUser(rt, userId);
      seat.ready = true;
      seat.connected = true;
      seat.everConnected = true;
      return { events: [], actor: { type: 'user', userId }, actionId: null, result: { allReady: rt.seats.every((s) => s.isBot || s.ready), status: rt.status } };
    });
    const r = res?.result as { allReady: boolean; status: string } | undefined;
    if (r?.allReady && r.status === 'waiting') await runtime.start(matchId);
  },

  /** Starts a waiting match (countdown elapsed or everyone ready). Tournament no-shows forfeit. */
  async start(matchId: string) {
    return mutate(matchId, async (rt) => {
      if (rt.status !== 'waiting') return null;
      rt.status = 'active';
      rt.startedAt = Date.now();
      const events: GameEvent[] = [];
      const notices: Mutation['notices'] = [];
      if (rt.mode === 'tournament') {
        for (const s of rt.seats) {
          if (!s.isBot && !s.everConnected && rt.game.phase !== 'finished') {
            apply(rt, forfeitPlayer(rt.game, s.seat, 'no_show'), events);
            notices.push({ event: ServerEvents.PlayerForfeited, data: { seat: s.seat, reason: 'no_show' } });
          }
        }
        if (rt.game.phase === 'finished') rt.endReason = 'forfeit';
      }
      await execute(pool, "UPDATE matches SET status = 'active', started_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'waiting'", [matchId]);
      await enqueue('match.duration-limit', { matchId }, { delayMs: rt.config.maxDurationMs, jobId: `dur_${matchId}` });
      notices.push({ event: ServerEvents.MatchStarted, data: snapshotFor(rt, null) });
      return { events, actor: { type: 'system' }, actionId: null, notices, reschedule: true };
    });
  },

  /**
   * A human's turn timer expired. Nothing is played for them: the turn is simply lost (even if they had
   * already rolled) and counts as a miss. Misses are counted for the whole match; at maxMissedTurns the
   * player is out (forfeits) but may keep watching.
   */
  async handleTurnTimeout(matchId: string, version: number) {
    return mutate(matchId, (rt) => {
      if (rt.status !== 'active' || rt.game.version !== version || rt.game.phase === 'finished') return null;
      const seat = rt.seats[rt.game.currentSeat];
      const events: GameEvent[] = [];
      if (seat.isBot) {
        // Safety net in case a computer-seat job was lost: act for it now.
        botStep(rt, seat, events);
        return { events, actor: { type: 'bot', seat: seat.seat }, actionId: null };
      }
      seat.missedTurns += 1;
      const max = rt.config.maxMissedTurns;
      const notices: Mutation['notices'] = [{ event: ServerEvents.PlayerTimeout, data: { seat: seat.seat, missedTurns: seat.missedTurns, maxMissedTurns: max } }];
      if (seat.missedTurns >= max) {
        apply(rt, forfeitPlayer(rt.game, seat.seat, 'missed_turns'), events);
        notices.push({ event: ServerEvents.PlayerForfeited, data: { seat: seat.seat, reason: 'missed_turns' } });
        if ((rt.game.phase as string) === 'finished') rt.endReason = 'abandoned';
      } else {
        apply(rt, skipTurn(rt.game, seat.seat, 'timeout'), events);
      }
      return { events, actor: { type: 'system' }, actionId: null, notices };
    });
  },

  async handleBotAction(matchId: string, version: number) {
    return mutate(matchId, (rt) => {
      if (rt.status !== 'active' || rt.game.version !== version || rt.game.phase === 'finished') return null;
      const seat = rt.seats[rt.game.currentSeat];
      if (!seat.isBot) return null;
      const events: GameEvent[] = [];
      botStep(rt, seat, events);
      return { events, actor: { type: 'bot', seat: seat.seat }, actionId: null };
    });
  },

  async markConnected(matchId: string, userId: number) {
    const res = await mutate(matchId, (rt) => {
      const seat = rt.seats.find((s) => s.userId === userId);
      if (!seat) return null;
      const wasDisconnected = !seat.connected && seat.everConnected;
      seat.connected = true;
      seat.everConnected = true;
      seat.disconnectedAt = null;
      if (!wasDisconnected) return { events: [], actor: { type: 'user', userId }, actionId: null };
      return { events: [], actor: { type: 'user', userId }, actionId: null, notices: [{ event: ServerEvents.PlayerReconnected, data: { seat: seat.seat } }] };
    });
    return res?.rt ?? null;
  },

  /** A disconnected player keeps their seat; their turns simply time out (and count as misses) until they return. */
  async markDisconnected(matchId: string, userId: number) {
    await mutate(matchId, async (rt) => {
      const seat = rt.seats.find((s) => s.userId === userId);
      if (!seat || !seat.connected || (rt.status !== 'active' && rt.status !== 'waiting')) return null;
      // A fast reconnect can be processed before this disconnect: if a live socket exists, the player is back.
      if ((await redis.scard(keys.presence(userId))) > 0) return null;
      seat.connected = false;
      seat.disconnectedAt = Date.now();
      return { events: [], actor: { type: 'system' }, actionId: null, notices: [{ event: ServerEvents.PlayerDisconnected, data: { seat: seat.seat } }] };
    });
  },

  /**
   * Player leaves: forfeits if still playing (entry fee is not refunded), or simply stops watching if they
   * are already out or finished. Either way the match is no longer their active match.
   */
  async leave(matchId: string, userId: number) {
    const res = await mutate(matchId, async (rt) => {
      const seat = seatOfUser(rt, userId);
      if (rt.status === 'waiting' || rt.status === 'active') {
        if (!rt.game.players[seat.seat].active || rt.game.phase === 'finished') return null;
        if (rt.status === 'waiting') {
          // Leaving during the countdown starts the match immediately so the remaining players are not left waiting.
          rt.status = 'active';
          rt.startedAt = Date.now();
          await execute(pool, "UPDATE matches SET status = 'active', started_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'waiting'", [matchId]);
          await enqueue('match.duration-limit', { matchId }, { delayMs: rt.config.maxDurationMs, jobId: `dur_${matchId}` });
        }
        const events: GameEvent[] = [];
        apply(rt, forfeitPlayer(rt.game, seat.seat, 'left'), events);
        if ((rt.game.phase as string) === 'finished') rt.endReason = 'forfeit';
        return { events, actor: { type: 'user', userId }, actionId: null, notices: [{ event: ServerEvents.PlayerForfeited, data: { seat: seat.seat, reason: 'left' } }] };
      }
      return null;
    });
    const k = keys.userActiveMatch(userId);
    if ((await redis.get(k)) === matchId) await redis.del(k);
    realtime.leaveUserFromMatch(userId, matchId);
    return res;
  },

  /**
   * Joining another game removes the player from their current one: they forfeit it if still playing,
   * or stop watching it if they were already out. Returns the match they were removed from.
   */
  async evict(userId: number, keepMatchId?: string) {
    const current = await redis.get(keys.userActiveMatch(userId));
    if (!current || current === keepMatchId) return null;
    const rt = await loadRuntime(current);
    if (!rt || !rt.seats.some((s) => s.userId === userId)) {
      await redis.del(keys.userActiveMatch(userId));
      return null;
    }
    await runtime.leave(current, userId).catch((err) => logger.warn({ err, userId, matchId: current }, 'evict: leave failed'));
    return current;
  },

  async handleDurationLimit(matchId: string) {
    return mutate(matchId, (rt) => {
      if (rt.status !== 'active' || rt.game.phase === 'finished') return null;
      const events: GameEvent[] = [];
      apply(rt, forceFinish(rt.game), events);
      rt.endReason = 'duration_limit';
      return { events, actor: { type: 'system' }, actionId: null };
    });
  },

  /** Admin/system termination; the caller handles refunds. */
  async terminate(matchId: string, status: 'cancelled' | 'abandoned') {
    return mutate(matchId, (rt) => {
      if (rt.status === 'completed' || rt.status === 'cancelled') return null;
      rt.status = status;
      rt.turnDeadline = null;
      return { events: [], actor: { type: 'system' }, actionId: null };
    });
  },

  /** Recovery: re-arm turn/bot jobs for an active match whose deadline passed without action (lost jobs). */
  async kick(matchId: string) {
    return mutate(matchId, (rt) => {
      if (rt.status === 'waiting' && Date.now() > rt.startsAt + 10_000) return null; // start handled by caller
      if (rt.status !== 'active' || rt.game.phase === 'finished') return null;
      if (rt.turnDeadline && rt.turnDeadline > Date.now() - 5000) return null;
      return { events: [], actor: { type: 'system' }, actionId: null, reschedule: true };
    });
  },

  async clearUserPointers(rt: MatchRuntime) {
    for (const s of rt.seats) {
      if (s.userId === null) continue;
      const k = keys.userActiveMatch(s.userId);
      const cur = await redis.get(k);
      if (cur === rt.matchId) await redis.del(k);
    }
  },
};

function botStep(rt: MatchRuntime, seat: SeatRuntime, events: GameEvent[]) {
  if (rt.game.phase === 'awaiting_roll') {
    apply(rt, applyRoll(rt.game, seat.seat, rollDice()), events);
    return;
  }
  if (rt.game.phase === 'awaiting_move') {
    const move = chooseBotMove(rt.game, seat.seat, seat.botProfile, Math.random);
    if (move) apply(rt, applyMove(rt.game, seat.seat, move.tokenIndex), events);
  }
}
