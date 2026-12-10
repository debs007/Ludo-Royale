import { BASE, FINISH, LAST_TRACK_PROGRESS, absoluteCell, type Color } from './constants';
import { isSafeCell, normalizeRules, type RulesConfig } from './rules';

export type Phase = 'awaiting_roll' | 'awaiting_move' | 'finished';

export interface PlayerState {
  seat: number;
  color: Color;
  /** Relative progress per token (see constants.ts). */
  tokens: number[];
  hasCaptured: boolean;
  /** 1-based finishing place, null while still playing. */
  finishedRank: number | null;
  /** False once the player forfeited / abandoned (tokens removed from the board). */
  active: boolean;
}

export interface GameState {
  rules: RulesConfig;
  players: PlayerState[];
  currentSeat: number;
  phase: Phase;
  dice: number | null;
  consecutiveSixes: number;
  turn: number;
  /** Monotonic counter, incremented by every accepted transition. */
  version: number;
  /** Seats in final order once the game is finished (winner first). */
  rankings: number[];
  winnerSeat: number | null;
}

export interface Capture {
  seat: number;
  tokenIndex: number;
  cell: number;
}

export interface Move {
  tokenIndex: number;
  from: number;
  to: number;
  /** Relative progress values visited, in order, ending with `to`. */
  path: number[];
  captures: Capture[];
  isRelease: boolean;
  entersHomeColumn: boolean;
  finishes: boolean;
}

export type GameEvent =
  | { type: 'dice_rolled'; seat: number; value: number }
  | { type: 'no_moves'; seat: number; value: number }
  | { type: 'turn_forfeited'; seat: number; reason: 'consecutive_sixes' }
  | { type: 'token_moved'; seat: number; tokenIndex: number; from: number; to: number; path: number[] }
  | { type: 'token_captured'; seat: number; tokenIndex: number; bySeat: number; cell: number }
  | { type: 'token_finished'; seat: number; tokenIndex: number }
  | { type: 'extra_turn'; seat: number; reason: 'six' | 'capture' | 'finish' }
  | { type: 'turn_changed'; seat: number; previousSeat: number; reason: TurnChangeReason }
  | { type: 'turn_skipped'; seat: number; reason: string }
  | { type: 'player_finished'; seat: number; rank: number }
  | { type: 'player_forfeited'; seat: number; reason: string }
  | { type: 'game_over'; winnerSeat: number; rankings: number[] };

export type TurnChangeReason = 'move' | 'no_moves' | 'consecutive_sixes' | 'skipped' | 'forfeit';

export interface Transition {
  state: GameState;
  events: GameEvent[];
}

export class GameRuleError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'GameRuleError';
  }
}

/** Fast, environment-independent deep copy of a game state. */
export function cloneState(s: GameState): GameState {
  return {
    ...s,
    rules: { ...s.rules, releaseValues: [...s.rules.releaseValues] },
    players: s.players.map((p) => ({ ...p, tokens: [...p.tokens] })),
    rankings: [...s.rankings],
  };
}
const clone = cloneState;

export function createGame(colors: Color[], rules: Partial<RulesConfig> = {}): GameState {
  if (colors.length < 2 || colors.length > 4) throw new GameRuleError('INVALID_PLAYERS', 'A game needs 2–4 players');
  if (new Set(colors).size !== colors.length) throw new GameRuleError('INVALID_PLAYERS', 'Colours must be unique');
  const r = normalizeRules(rules);
  return {
    rules: r,
    players: colors.map((color, seat) => ({
      seat,
      color,
      tokens: Array.from({ length: r.tokensPerPlayer }, () => BASE),
      hasCaptured: false,
      finishedRank: null,
      active: true,
    })),
    currentSeat: 0,
    phase: 'awaiting_roll',
    dice: null,
    consecutiveSixes: 0,
    turn: 1,
    version: 0,
    rankings: [],
    winnerSeat: null,
  };
}

function opponentsOnCell(state: GameState, seat: number, abs: number): Capture[] {
  const out: Capture[] = [];
  for (const p of state.players) {
    if (p.seat === seat || !p.active) continue;
    p.tokens.forEach((prog, tokenIndex) => {
      if (absoluteCell(p.color, prog) === abs) out.push({ seat: p.seat, tokenIndex, cell: abs });
    });
  }
  return out;
}

function isBlockadeFor(state: GameState, seat: number, abs: number): boolean {
  for (const p of state.players) {
    if (p.seat === seat || !p.active) continue;
    let n = 0;
    for (const prog of p.tokens) if (absoluteCell(p.color, prog) === abs) n++;
    if (n >= 2) return true;
  }
  return false;
}

/** Compute the move for one token with a given dice value, or null when illegal. */
export function computeMove(state: GameState, seat: number, tokenIndex: number, dice: number): Move | null {
  const player = state.players[seat];
  if (!player || !player.active) return null;
  const from = player.tokens[tokenIndex];
  if (from === undefined || from === FINISH) return null;
  const rules = state.rules;

  if (from === BASE) {
    if (!rules.releaseValues.includes(dice)) return null;
    const abs = absoluteCell(player.color, 0)!;
    if (rules.blockadesEnabled && isBlockadeFor(state, seat, abs)) return null;
    const captures = isSafeCell(abs, rules) ? [] : opponentsOnCell(state, seat, abs);
    return { tokenIndex, from, to: 0, path: [0], captures, isRelease: true, entersHomeColumn: false, finishes: false };
  }

  let to = from + dice;
  if (to > FINISH) {
    if (rules.exactRollToFinish) return null;
    to = FINISH;
  }
  const path: number[] = [];
  for (let p = from + 1; p <= to; p++) path.push(p);

  if (rules.blockadesEnabled) {
    for (const p of path) {
      if (p > LAST_TRACK_PROGRESS) break;
      if (isBlockadeFor(state, seat, absoluteCell(player.color, p)!)) return null;
    }
  }

  let captures: Capture[] = [];
  if (to <= LAST_TRACK_PROGRESS) {
    const abs = absoluteCell(player.color, to)!;
    if (!isSafeCell(abs, rules)) captures = opponentsOnCell(state, seat, abs);
  }
  return {
    tokenIndex,
    from,
    to,
    path,
    captures,
    isRelease: false,
    entersHomeColumn: from <= LAST_TRACK_PROGRESS && to > LAST_TRACK_PROGRESS,
    finishes: to === FINISH,
  };
}

export function getLegalMoves(state: GameState, seat: number = state.currentSeat): Move[] {
  if (state.phase !== 'awaiting_move' || state.dice === null || seat !== state.currentSeat) return [];
  const moves: Move[] = [];
  state.players[seat].tokens.forEach((_, i) => {
    const m = computeMove(state, seat, i, state.dice!);
    if (m) moves.push(m);
  });
  return moves;
}

function playing(state: GameState) {
  return state.players.filter((p) => p.active && p.finishedRank === null);
}

function nextSeat(state: GameState, from: number): number {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const s = (from + i) % n;
    const p = state.players[s];
    if (p.active && p.finishedRank === null) return s;
  }
  return from;
}

function progressScore(p: PlayerState): number {
  return p.tokens.reduce((sum, t) => sum + (t === BASE ? 0 : t + 1), 0);
}

function advanceTurn(s: GameState, events: GameEvent[], reason: TurnChangeReason) {
  const prev = s.currentSeat;
  s.currentSeat = nextSeat(s, prev);
  s.phase = 'awaiting_roll';
  s.dice = null;
  s.consecutiveSixes = 0;
  s.turn += 1;
  events.push({ type: 'turn_changed', seat: s.currentSeat, previousSeat: prev, reason });
}

/** Finishes the game if the end condition is met. Returns true when finished. */
function checkGameOver(s: GameState, events: GameEvent[]): boolean {
  const stillPlaying = playing(s);
  const finishedSeats = s.players
    .filter((p) => p.finishedRank !== null)
    .sort((a, b) => a.finishedRank! - b.finishedRank!)
    .map((p) => p.seat);
  const firstFinisherEnds = s.rules.endCondition === 'first_finisher' && finishedSeats.length > 0;
  if (!firstFinisherEnds && stillPlaying.length > 1) return false;

  const rest = stillPlaying.sort((a, b) => progressScore(b) - progressScore(a) || a.seat - b.seat).map((p) => p.seat);
  const forfeited = s.players.filter((p) => !p.active && p.finishedRank === null).map((p) => p.seat);
  s.rankings = [...finishedSeats, ...rest, ...forfeited];
  s.winnerSeat = s.rankings[0];
  s.phase = 'finished';
  s.dice = null;
  events.push({ type: 'game_over', winnerSeat: s.winnerSeat, rankings: s.rankings });
  return true;
}

function assertTurn(state: GameState, seat: number, phase: Phase) {
  if (state.phase === 'finished') throw new GameRuleError('GAME_FINISHED', 'The game is already finished');
  if (seat !== state.currentSeat) throw new GameRuleError('NOT_YOUR_TURN', 'It is not this player\'s turn');
  if (state.phase !== phase) {
    throw new GameRuleError('INVALID_PHASE', `Expected phase ${phase}, current phase is ${state.phase}`);
  }
}

/** Apply a server-generated dice value. */
export function applyRoll(state: GameState, seat: number, value: number): Transition {
  assertTurn(state, seat, 'awaiting_roll');
  if (!Number.isInteger(value) || value < 1 || value > 6) throw new GameRuleError('INVALID_DICE', 'Dice value must be 1–6');
  const s = clone(state);
  const events: GameEvent[] = [{ type: 'dice_rolled', seat, value }];
  s.dice = value;
  if (value === 6) s.consecutiveSixes += 1;

  if (value === 6 && s.rules.maxConsecutiveSixes > 0 && s.consecutiveSixes >= s.rules.maxConsecutiveSixes) {
    events.push({ type: 'turn_forfeited', seat, reason: 'consecutive_sixes' });
    advanceTurn(s, events, 'consecutive_sixes');
  } else {
    s.phase = 'awaiting_move';
    if (getLegalMoves(s, seat).length === 0) {
      events.push({ type: 'no_moves', seat, value });
      if (value === 6 && s.rules.extraTurnOnSix) {
        s.phase = 'awaiting_roll';
        s.dice = null;
        events.push({ type: 'extra_turn', seat, reason: 'six' });
      } else {
        advanceTurn(s, events, 'no_moves');
      }
    }
  }
  s.version += 1;
  return { state: s, events };
}

/** Move one of the current player's tokens using the rolled dice. */
export function applyMove(state: GameState, seat: number, tokenIndex: number): Transition {
  assertTurn(state, seat, 'awaiting_move');
  const move = computeMove(state, seat, tokenIndex, state.dice!);
  if (!move) throw new GameRuleError('ILLEGAL_MOVE', 'That token cannot move with the current dice');

  const s = clone(state);
  const events: GameEvent[] = [];
  const player = s.players[seat];
  player.tokens[tokenIndex] = move.to;
  events.push({ type: 'token_moved', seat, tokenIndex, from: move.from, to: move.to, path: move.path });

  for (const c of move.captures) {
    s.players[c.seat].tokens[c.tokenIndex] = BASE;
    events.push({ type: 'token_captured', seat: c.seat, tokenIndex: c.tokenIndex, bySeat: seat, cell: c.cell });
  }
  if (move.captures.length) player.hasCaptured = true;
  if (move.finishes) events.push({ type: 'token_finished', seat, tokenIndex });

  if (player.tokens.every((t) => t === FINISH)) {
    const rank = s.players.filter((p) => p.finishedRank !== null).length + 1;
    player.finishedRank = rank;
    events.push({ type: 'player_finished', seat, rank });
  }

  if (!checkGameOver(s, events)) {
    const playerDone = player.finishedRank !== null;
    const reason: 'six' | 'capture' | 'finish' | null = playerDone
      ? null
      : move.captures.length && s.rules.extraTurnOnCapture
        ? 'capture'
        : move.finishes && s.rules.extraTurnOnFinish
          ? 'finish'
          : s.dice === 6 && s.rules.extraTurnOnSix
            ? 'six'
            : null;
    if (reason) {
      s.phase = 'awaiting_roll';
      s.dice = null;
      events.push({ type: 'extra_turn', seat, reason });
    } else {
      advanceTurn(s, events, 'move');
    }
  }
  s.version += 1;
  return { state: s, events };
}

/** Skip the current player's turn (e.g. turn timer expired). */
export function skipTurn(state: GameState, seat: number, reason = 'timeout'): Transition {
  if (state.phase === 'finished') throw new GameRuleError('GAME_FINISHED', 'The game is already finished');
  if (seat !== state.currentSeat) throw new GameRuleError('NOT_YOUR_TURN', 'It is not this player\'s turn');
  const s = clone(state);
  const events: GameEvent[] = [{ type: 'turn_skipped', seat, reason }];
  advanceTurn(s, events, 'skipped');
  s.version += 1;
  return { state: s, events };
}

/** Remove a player from the game (abandonment, repeated timeouts, leaving). */
export function forfeitPlayer(state: GameState, seat: number, reason = 'abandoned'): Transition {
  if (state.phase === 'finished') throw new GameRuleError('GAME_FINISHED', 'The game is already finished');
  const p = state.players[seat];
  if (!p) throw new GameRuleError('INVALID_SEAT', 'Unknown seat');
  if (!p.active) throw new GameRuleError('ALREADY_FORFEITED', 'Player already forfeited');
  const s = clone(state);
  const events: GameEvent[] = [];
  const sp = s.players[seat];
  sp.active = false;
  sp.tokens = sp.tokens.map(() => BASE);
  events.push({ type: 'player_forfeited', seat, reason });
  if (!checkGameOver(s, events) && s.currentSeat === seat) advanceTurn(s, events, 'forfeit');
  s.version += 1;
  return { state: s, events };
}

/** End the game immediately (e.g. match duration limit). Remaining players are ranked by progress. */
export function forceFinish(state: GameState): Transition {
  if (state.phase === 'finished') throw new GameRuleError('GAME_FINISHED', 'The game is already finished');
  const s = clone(state);
  const events: GameEvent[] = [];
  const finished = s.players.filter((p) => p.finishedRank !== null).sort((a, b) => a.finishedRank! - b.finishedRank!).map((p) => p.seat);
  const rest = playing(s).sort((a, b) => progressScore(b) - progressScore(a) || a.seat - b.seat).map((p) => p.seat);
  const forfeited = s.players.filter((p) => !p.active && p.finishedRank === null).map((p) => p.seat);
  s.rankings = [...finished, ...rest, ...forfeited];
  s.winnerSeat = s.rankings[0];
  s.phase = 'finished';
  s.dice = null;
  events.push({ type: 'game_over', winnerSeat: s.winnerSeat, rankings: s.rankings });
  s.version += 1;
  return { state: s, events };
}

/** Lightweight public projection: the full state is public information in Ludo. */
export function publicState(state: GameState) {
  return {
    players: state.players.map((p) => ({
      seat: p.seat,
      color: p.color,
      tokens: [...p.tokens],
      finishedRank: p.finishedRank,
      active: p.active,
    })),
    currentSeat: state.currentSeat,
    phase: state.phase,
    dice: state.dice,
    turn: state.turn,
    version: state.version,
    rankings: [...state.rankings],
    winnerSeat: state.winnerSeat,
    rules: state.rules,
  };
}
export type PublicGameState = ReturnType<typeof publicState>;
