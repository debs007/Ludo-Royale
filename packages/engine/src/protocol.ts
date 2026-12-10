import type { Color } from './constants';
import type { GameEvent, PublicGameState } from './game';

/**
 * Real-time protocol shared by the socket server and clients.
 * Every client action carries a unique actionId (idempotency / replay protection) and the
 * state version it was based on. Every server event carries the authoritative state version.
 */
export const PROTOCOL_VERSION = 1 as const;

export const ClientEvents = {
  MatchJoin: 'match:join',
  MatchLeave: 'match:leave',
  MatchReady: 'match:ready',
  MatchReconnect: 'match:reconnect',
  DiceRoll: 'dice:roll',
  TokenMove: 'token:move',
  Heartbeat: 'player:heartbeat',
  ChatSend: 'chat:send',
} as const;

export const ServerEvents = {
  AuthSuccess: 'auth:success',
  MatchmakingStatus: 'matchmaking:status',
  MatchCreated: 'match:created',
  MatchJoined: 'match:joined',
  MatchState: 'match:state',
  MatchStarted: 'match:started',
  TurnChanged: 'turn:changed',
  DiceResult: 'dice:result',
  TokenMoved: 'token:moved',
  TokenCaptured: 'token:captured',
  PlayerDisconnected: 'player:disconnected',
  PlayerReconnected: 'player:reconnected',
  PlayerTimeout: 'player:timeout',
  PlayerForfeited: 'player:forfeited',
  MatchCompleted: 'match:completed',
  MatchCancelled: 'match:cancelled',
  WalletUpdated: 'wallet:updated',
  Notification: 'notification:new',
  ChatMessage: 'chat:message',
  GameEvents: 'game:events',
  Error: 'error',
} as const;

export type ClientEventName = (typeof ClientEvents)[keyof typeof ClientEvents];
export type ServerEventName = (typeof ServerEvents)[keyof typeof ServerEvents];

export interface ClientEnvelope<T> {
  v: typeof PROTOCOL_VERSION;
  /** Client-generated UUID; the server rejects re-used actionIds per match. */
  actionId: string;
  data: T;
}

export interface ServerEnvelope<T> {
  v: typeof PROTOCOL_VERSION;
  matchId?: string;
  stateVersion?: number;
  ts: number;
  data: T;
}

export type Ack<T = unknown> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

export interface MatchJoinPayload {
  matchId: string;
}
export interface DiceRollPayload {
  matchId: string;
  stateVersion: number;
}
export interface TokenMovePayload {
  matchId: string;
  tokenIndex: number;
  stateVersion: number;
}
export interface ChatPayload {
  matchId: string;
  /** Preset quick-chat id (free text is disabled by default for moderation). */
  presetId: string;
}

/** Server-internal match mode. Players only ever see {@link PublicMatchMode}. */
export type MatchMode = 'classic' | 'bot' | 'tournament';
/** Mode as shown to players: computer-opponent games are simply "practice". */
export type PublicMatchMode = 'classic' | 'practice' | 'tournament';
export const toPublicMode = (m: MatchMode): PublicMatchMode => (m === 'bot' ? 'practice' : m);
export type MatchStatus = 'waiting' | 'active' | 'completed' | 'cancelled' | 'abandoned';

/** Seat as seen by players. Deliberately identical for every opponent (no ids, no opponent type). */
export interface MatchSeatInfo {
  seat: number;
  color: Color;
  displayName: string;
  avatarUrl: string | null;
  connected: boolean;
  /** Turns this player let expire; at `maxMissedTurns` they are out. */
  missedTurns: number;
}

export interface MatchSnapshot {
  matchId: string;
  mode: PublicMatchMode;
  status: MatchStatus;
  categoryId: number | null;
  categoryName: string | null;
  entryFee: number;
  prizePool: number;
  seats: MatchSeatInfo[];
  game: PublicGameState;
  turnDeadline: number | null;
  mySeat: number | null;
  maxMissedTurns: number;
  stateVersion: number;
}

export interface GameEventsPayload {
  events: GameEvent[];
  game: PublicGameState;
  turnDeadline: number | null;
  /** Action id that produced these events (lets the client reconcile its own action). */
  actionId: string | null;
}

export interface MatchCompletedPayload {
  winnerSeat: number;
  rankings: number[];
  rewards: { seat: number; amount: number }[];
  reason: 'finished' | 'abandoned' | 'forfeit' | 'duration_limit';
}

export const QUICK_CHAT_PRESETS: Record<string, string> = {
  gg: 'Good game!',
  gl: 'Good luck!',
  nice: 'Nice move!',
  oops: 'Oops!',
  hurry: 'Please hurry up',
  wow: 'Wow!',
  thanks: 'Thanks!',
  revenge: 'Revenge time!',
};
