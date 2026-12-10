import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { ClientEvents, QUICK_CHAT_PRESETS, ServerEvents, type Ack } from '@ludo/engine';
import { logger } from '../config/logger';
import { keys, redis } from '../redis/client';
import { runtime } from '../matches/match.runtime';
import { matches } from '../matches/match.service';
import { AppError } from '../utils/errors';
import { envelope, realtime, rooms } from './realtime';

const PRESENCE_TTL_S = 90;

const envelopeSchema = <T extends z.ZodTypeAny>(data: T) => z.object({ v: z.literal(1), actionId: z.string().min(8).max(64), data });
const matchRef = z.object({ matchId: z.string().uuid() });
const schemas = {
  join: envelopeSchema(matchRef.extend({ lastVersion: z.number().int().optional() })),
  roll: envelopeSchema(matchRef.extend({ stateVersion: z.number().int().min(0) })),
  move: envelopeSchema(matchRef.extend({ stateVersion: z.number().int().min(0), tokenIndex: z.number().int().min(0).max(3) })),
  simple: envelopeSchema(matchRef),
  chat: envelopeSchema(matchRef.extend({ presetId: z.string().max(20) })),
  heartbeat: z.object({ v: z.literal(1) }).passthrough().optional(),
};

/** Simple per-socket token bucket: `rate` actions per second, burst `burst`. */
function limiter(rate: number, burst: number) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * rate);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

type Handler<T> = (data: T, socket: Socket) => Promise<unknown>;

function on<T>(socket: Socket, event: string, schema: z.ZodTypeAny, allow: () => boolean, fn: Handler<T>) {
  socket.on(event, async (raw: unknown, ack?: (r: Ack) => void) => {
    const reply = typeof ack === 'function' ? ack : () => undefined;
    if (!allow()) return reply({ ok: false, error: { code: 'RATE_LIMITED', message: 'Slow down' } });
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return reply({ ok: false, error: { code: 'BAD_PAYLOAD', message: 'Invalid payload' } });
    try {
      const data = await fn(parsed.data as T, socket);
      reply({ ok: true, data });
    } catch (err) {
      if (err instanceof AppError) return reply({ ok: false, error: { code: err.code, message: err.message } });
      if ((err as { code?: string }).code === 'LOCK_TIMEOUT') return reply({ ok: false, error: { code: 'BUSY', message: 'Server busy, retry' } });
      logger.error({ err, event, userId: socket.data.userId }, 'socket handler error');
      reply({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
    }
  });
}

async function assertSeat(matchId: string, userId: number) {
  const rt = await runtime.get(matchId);
  if (!rt) throw new AppError('NOT_FOUND', 'Match not found', 404);
  if (!rt.seats.some((s) => s.userId === userId)) throw new AppError('FORBIDDEN', 'You are not a player in this match', 403);
  return rt;
}

export function registerHandlers(io: Server, socket: Socket) {
  const userId: number = socket.data.userId;
  const actionAllowed = limiter(8, 12);
  const chatAllowed = limiter(0.5, 3);
  const cheapAllowed = limiter(5, 10);

  socket.join(rooms.user(userId));

  const joinMatch = async (d: { data: { matchId: string } }) => {
    const rt = await assertSeat(d.data.matchId, userId);
    const seat = rt.seats.find((s) => s.userId === userId)!;
    const playing = (rt.status === 'waiting' || rt.status === 'active') && rt.game.phase !== 'finished' && rt.game.players[seat.seat].active;
    if (playing) {
      // Opening a live game you're playing in (e.g. a tournament match) takes you out of any other one.
      await runtime.evict(userId, d.data.matchId);
      await redis.set(keys.userActiveMatch(userId), d.data.matchId, 'EX', 6 * 3600);
    }
    await socket.join(rooms.match(d.data.matchId));
    const connected = await runtime.markConnected(d.data.matchId, userId);
    return connected ? runtime.snapshot(d.data.matchId, userId) : null;
  };

  on(socket, ClientEvents.MatchJoin, schemas.join, cheapAllowed, joinMatch);
  on(socket, ClientEvents.MatchReconnect, schemas.join, cheapAllowed, joinMatch);
  on<{ data: { matchId: string } }>(socket, ClientEvents.MatchReady, schemas.simple, cheapAllowed, async (d) => {
    await runtime.setReady(d.data.matchId, userId);
    return { ready: true };
  });
  on<{ actionId: string; data: { matchId: string; stateVersion: number } }>(socket, ClientEvents.DiceRoll, schemas.roll, actionAllowed, async (d) => {
    const r = await runtime.roll(d.data.matchId, userId, d.actionId, d.data.stateVersion);
    return r?.result ?? null;
  });
  on<{ actionId: string; data: { matchId: string; stateVersion: number; tokenIndex: number } }>(socket, ClientEvents.TokenMove, schemas.move, actionAllowed, async (d) => {
    const r = await runtime.move(d.data.matchId, userId, d.data.tokenIndex, d.actionId, d.data.stateVersion);
    return r?.result ?? null;
  });
  on<{ data: { matchId: string } }>(socket, ClientEvents.MatchLeave, schemas.simple, cheapAllowed, async (d) => {
    await assertSeat(d.data.matchId, userId);
    await runtime.leave(d.data.matchId, userId);
    await socket.leave(rooms.match(d.data.matchId));
    return { left: true };
  });
  on<{ data: { matchId: string; presetId: string } }>(socket, ClientEvents.ChatSend, schemas.chat, chatAllowed, async (d) => {
    const text = QUICK_CHAT_PRESETS[d.data.presetId];
    if (!text) throw new AppError('BAD_PAYLOAD', 'Unknown quick chat message', 400);
    const rt = await assertSeat(d.data.matchId, userId);
    const seat = rt.seats.find((s) => s.userId === userId)!.seat;
    realtime.toMatch(d.data.matchId, ServerEvents.ChatMessage, { seat, presetId: d.data.presetId, text });
    return { sent: true };
  });
  on(socket, ClientEvents.Heartbeat, schemas.heartbeat, cheapAllowed, async () => {
    await redis.expire(keys.presence(userId), PRESENCE_TTL_S);
    return { serverTime: Date.now() };
  });

  socket.on('disconnect', async () => {
    try {
      await redis.srem(keys.presence(userId), socket.id);
      const left = await redis.scard(keys.presence(userId));
      if (left === 0) {
        await redis.srem(keys.online(), String(userId));
        const matchId = await redis.get(keys.userActiveMatch(userId));
        if (matchId) await runtime.markDisconnected(matchId, userId);
      }
    } catch (err) {
      logger.warn({ err, userId }, 'disconnect handling failed');
    }
  });
}

/** Called once per new authenticated socket. */
export async function onConnection(io: Server, socket: Socket) {
  const userId: number = socket.data.userId;
  registerHandlers(io, socket);
  await redis.multi().sadd(keys.presence(userId), socket.id).expire(keys.presence(userId), PRESENCE_TTL_S).sadd(keys.online(), String(userId)).exec();
  const active = await matches.activeMatchFor(userId).catch(() => null);
  if (active) {
    await socket.join(rooms.match(active.matchId));
    await runtime.markConnected(active.matchId, userId).catch(() => undefined);
  }
  socket.emit(ServerEvents.AuthSuccess, envelope({ userId, serverTime: Date.now(), activeMatchId: active?.matchId ?? null }));
}
