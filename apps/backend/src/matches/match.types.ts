import type { BotProfile, Color, GameState, MatchMode, MatchStatus } from '@ludo/engine';

export interface SeatRuntime {
  seat: number;
  color: Color;
  userId: number | null;
  botId: number | null;
  isBot: boolean;
  displayName: string;
  avatarUrl: string | null;
  /** Strategy used for computer-controlled seats (never used for humans: a missed turn is just missed). */
  botProfile: BotProfile;
  connected: boolean;
  everConnected: boolean;
  ready: boolean;
  /** Total turns this player let expire in the match (not reset by playing); at maxMissedTurns they are out. */
  missedTurns: number;
  captures: number;
  disconnectedAt: number | null;
  ticketId: string | null;
  tournamentParticipantId: number | null;
}

export interface RuntimeConfig {
  turnTimeoutMs: number;
  maxMissedTurns: number;
  botDelayMs: [number, number];
  maxDurationMs: number;
  snapshotEvery: number;
  tokenStepMs: number;
  diceRollMs: number;
}

/** Authoritative match state held in Redis (and periodically snapshotted to MySQL). */
export interface MatchRuntime {
  matchId: string;
  mode: MatchMode;
  status: MatchStatus;
  categoryId: number | null;
  categoryName: string | null;
  tournamentMatchId: number | null;
  entryFee: number;
  prizePool: number;
  rewards: { rank: number; amount: number }[];
  seats: SeatRuntime[];
  game: GameState;
  config: RuntimeConfig;
  turnDeadline: number | null;
  startsAt: number;
  startedAt: number | null;
  endReason: 'finished' | 'abandoned' | 'forfeit' | 'duration_limit' | null;
  recentActionIds: string[];
  createdAt: number;
}

export type Actor = { type: 'user'; userId: number } | { type: 'bot'; seat: number } | { type: 'system' };
