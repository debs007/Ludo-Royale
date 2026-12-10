import type { RowDataPacket } from 'mysql2/promise';
import { applyMove, applyRoll, forceFinish, forfeitPlayer, publicState, skipTurn, toPublicMode, type GameEvent, type MatchSnapshot } from '@ludo/engine';
import { logger } from '../config/logger';
import { execute, pool, query, queryOne } from '../database/pool';
import { keys, redis } from '../redis/client';
import type { Actor, MatchRuntime } from './match.types';

const STATE_TTL_S = 6 * 3600;
const FINISHED_TTL_S = 15 * 60;

export async function saveRuntime(rt: MatchRuntime) {
  const ttl = rt.status === 'active' || rt.status === 'waiting' ? STATE_TTL_S : FINISHED_TTL_S;
  await redis.set(keys.matchState(rt.matchId), JSON.stringify(rt), 'EX', ttl);
}

export async function writeSnapshot(rt: MatchRuntime) {
  await execute(
    pool,
    'INSERT IGNORE INTO match_snapshots (match_id, state_version, state) VALUES (?,?,CAST(? AS JSON))',
    [rt.matchId, rt.game.version, JSON.stringify(rt)],
  );
}

/** Append accepted events to the durable audit log (one row per engine event). */
export async function persistEvents(matchId: string, version: number, events: GameEvent[], actor: Actor, actionId: string | null) {
  if (!events.length) return;
  const actorType = actor.type;
  const rows = events.map((e, i) => [
    matchId,
    version,
    i,
    actionId,
    actorType,
    'seat' in e ? (e as { seat: number }).seat : null,
    e.type,
    JSON.stringify(e),
  ]);
  await pool.query(
    'INSERT IGNORE INTO match_events (match_id, state_version, event_index, action_id, actor, seat, event_type, payload) VALUES ?',
    [rows],
  );
}

/**
 * Load runtime state from Redis; if Redis lost it (restart/eviction), rebuild it from the latest
 * MySQL snapshot and deterministically replay the event log recorded after that snapshot.
 */
export async function loadRuntime(matchId: string): Promise<MatchRuntime | null> {
  const raw = await redis.get(keys.matchState(matchId));
  if (raw) return JSON.parse(raw) as MatchRuntime;
  return restoreFromDatabase(matchId);
}

export async function restoreFromDatabase(matchId: string): Promise<MatchRuntime | null> {
  const snap = await queryOne<RowDataPacket & { state: unknown; state_version: number }>(
    pool,
    'SELECT state, state_version FROM match_snapshots WHERE match_id = ? ORDER BY state_version DESC LIMIT 1',
    [matchId],
  );
  if (!snap) return null;
  const rt = (typeof snap.state === 'string' ? JSON.parse(snap.state) : snap.state) as MatchRuntime;
  const events = await query<RowDataPacket & { state_version: number; event_index: number; payload: unknown }>(
    pool,
    'SELECT state_version, event_index, payload FROM match_events WHERE match_id = ? AND state_version > ? AND event_index = 0 ORDER BY state_version',
    [matchId, snap.state_version],
  );
  let replayed = 0;
  for (const row of events) {
    const e = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as GameEvent;
    try {
      switch (e.type) {
        case 'dice_rolled':
          rt.game = applyRoll(rt.game, e.seat, e.value).state;
          break;
        case 'token_moved':
          rt.game = applyMove(rt.game, e.seat, e.tokenIndex).state;
          break;
        case 'turn_skipped':
          rt.game = skipTurn(rt.game, e.seat, e.reason).state;
          break;
        case 'player_forfeited':
          rt.game = forfeitPlayer(rt.game, e.seat, e.reason).state;
          break;
        case 'game_over':
          rt.game = forceFinish(rt.game).state;
          break;
        default:
          continue;
      }
      replayed++;
    } catch (err) {
      logger.error({ err, matchId, version: row.state_version }, 'event replay failed');
      break;
    }
  }
  // Nobody is known to be connected after a restore; clients re-join and are marked connected again.
  for (const s of rt.seats) if (!s.isBot) s.connected = false;
  if (rt.game.phase === 'finished' && rt.status === 'active') rt.status = 'completed';
  logger.warn({ matchId, fromVersion: snap.state_version, replayed }, 'match state restored from database');
  await saveRuntime(rt);
  return rt;
}

/**
 * The match as a player sees it. Every seat looks the same whoever (or whatever) occupies it:
 * no user/bot ids, no opponent type, and computer-opponent games are reported as "practice".
 */
export function snapshotFor(rt: MatchRuntime, userId: number | null): MatchSnapshot {
  return {
    matchId: rt.matchId,
    mode: toPublicMode(rt.mode),
    status: rt.status,
    categoryId: rt.categoryId,
    categoryName: rt.categoryName,
    entryFee: rt.entryFee,
    prizePool: rt.prizePool,
    seats: rt.seats.map((s) => ({
      seat: s.seat,
      color: s.color,
      displayName: s.displayName,
      avatarUrl: s.avatarUrl,
      connected: s.isBot ? true : s.connected,
      missedTurns: s.missedTurns,
    })),
    game: publicState(rt.game),
    turnDeadline: rt.turnDeadline,
    mySeat: userId === null ? null : (rt.seats.find((s) => s.userId === userId)?.seat ?? null),
    maxMissedTurns: rt.config.maxMissedTurns,
    stateVersion: rt.game.version,
  };
}
