import { colorsForPlayerCount } from './constants';
import { chooseBotMove, type BotProfile, type Rng } from './bot';
import { applyMove, applyRoll, createGame, type GameEvent, type GameState } from './game';
import type { RulesConfig } from './rules';

export interface SimulationResult {
  state: GameState;
  turns: number;
  events: GameEvent[];
}

/**
 * Runs a complete bot-vs-bot game. Used for tournament bot-vs-bot matches (resolved server-side
 * with the same rules and fair dice) and for engine tests.
 * `rollDice` must return a fair 1–6 value (crypto RNG on the server).
 */
export function simulateGame(
  profiles: BotProfile[],
  rollDice: () => number,
  rules: Partial<RulesConfig> = {},
  rng: Rng = Math.random,
  maxActions = 20000,
  keepEvents = false,
): SimulationResult {
  let state = createGame(colorsForPlayerCount(profiles.length), rules);
  const events: GameEvent[] = [];
  let actions = 0;
  while (state.phase !== 'finished') {
    if (++actions > maxActions) throw new Error('Simulation exceeded action limit');
    const seat = state.currentSeat;
    if (state.phase === 'awaiting_roll') {
      const t = applyRoll(state, seat, rollDice());
      state = t.state;
      if (keepEvents) events.push(...t.events);
    } else {
      const move = chooseBotMove(state, seat, profiles[seat], rng);
      if (!move) throw new Error('Inconsistent state: awaiting_move without legal moves');
      const t = applyMove(state, seat, move.tokenIndex);
      state = t.state;
      if (keepEvents) events.push(...t.events);
    }
  }
  return { state, turns: state.turn, events };
}
