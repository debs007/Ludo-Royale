import { Emitter } from '@socket.io/redis-emitter';
import { PROTOCOL_VERSION, type ServerEnvelope, type ServerEventName } from '@ludo/engine';
import type { Server } from 'socket.io';
import { env } from '../config/env';
import { createRawClient } from '../redis/client';

/**
 * Process-independent broadcaster. The socket server registers its `io` instance; API and worker
 * processes publish through the Socket.IO Redis emitter, which the Redis adapter fans out to
 * whichever socket node holds the target sockets.
 */
let io: Server | null = null;
let emitter: Emitter | null = null;

function target() {
  if (io) return io;
  // must use the same channel key as the socket server's Redis adapter
  if (!emitter) emitter = new Emitter(createRawClient('emitter'), { key: `${env.REDIS_PREFIX}io` });
  return emitter;
}

export const rooms = {
  match: (id: string) => `match:${id}`,
  user: (id: number) => `user:${id}`,
  admins: () => 'admins',
};

export function envelope<T>(data: T, matchId?: string, stateVersion?: number): ServerEnvelope<T> {
  return { v: PROTOCOL_VERSION, matchId, stateVersion, ts: Date.now(), data };
}

export const realtime = {
  attach(server: Server) {
    io = server;
  },
  toMatch<T>(matchId: string, event: ServerEventName, data: T, stateVersion?: number) {
    target().to(rooms.match(matchId)).emit(event, envelope(data, matchId, stateVersion));
  },
  /** One emit to the match room plus each player's personal room (Socket.IO de-duplicates sockets across rooms). */
  toMatchAndUsers<T>(matchId: string, userIds: number[], event: ServerEventName, data: T, stateVersion?: number) {
    let t = target().to(rooms.match(matchId));
    for (const u of userIds) t = t.to(rooms.user(u));
    t.emit(event, envelope(data, matchId, stateVersion));
  },
  toUser<T>(userId: number, event: ServerEventName, data: T, matchId?: string) {
    target().to(rooms.user(userId)).emit(event, envelope(data, matchId));
  },
  /** Make every socket of a user join a match room (works across nodes via the adapter). */
  joinUserToMatch(userId: number, matchId: string) {
    target().in(rooms.user(userId)).socketsJoin(rooms.match(matchId));
  },
  leaveUserFromMatch(userId: number, matchId: string) {
    target().in(rooms.user(userId)).socketsLeave(rooms.match(matchId));
  },
};
