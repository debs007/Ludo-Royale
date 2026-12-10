import { START_CELLS, STAR_CELLS } from './constants';

/** Admin-configurable rule variations. Every field is validated by `normalizeRules`. */
export interface RulesConfig {
  /** Tokens per player (2–4). */
  tokensPerPlayer: number;
  /** Dice values that release a token from base. Classic: [6]. */
  releaseValues: number[];
  /** Rolling a six grants another roll. */
  extraTurnOnSix: boolean;
  /** Rolling this many sixes in a row forfeits the turn (0 disables). */
  maxConsecutiveSixes: number;
  /** Capturing an opponent grants another roll. */
  extraTurnOnCapture: boolean;
  /** Bringing a token to the centre grants another roll. */
  extraTurnOnFinish: boolean;
  /** Start cells are safe (no captures). */
  startCellsSafe: boolean;
  /** Star cells are safe (no captures). */
  starCellsSafe: boolean;
  /** Two or more tokens of one colour on a track cell block opponents from passing or landing. */
  blockadesEnabled: boolean;
  /** A token needs the exact roll to reach the centre; otherwise overshoots finish anyway. */
  exactRollToFinish: boolean;
  /** `first_finisher` ends the match when one player finishes; `all_but_one` plays on for places. */
  endCondition: 'first_finisher' | 'all_but_one';
}

export const DEFAULT_RULES: RulesConfig = Object.freeze({
  tokensPerPlayer: 4,
  releaseValues: [6],
  extraTurnOnSix: true,
  maxConsecutiveSixes: 3,
  extraTurnOnCapture: true,
  extraTurnOnFinish: true,
  startCellsSafe: true,
  starCellsSafe: true,
  blockadesEnabled: false,
  exactRollToFinish: true,
  endCondition: 'first_finisher',
}) as RulesConfig;

export function normalizeRules(partial: Partial<RulesConfig> = {}): RulesConfig {
  const r: RulesConfig = { ...DEFAULT_RULES, ...partial, releaseValues: [...(partial.releaseValues ?? DEFAULT_RULES.releaseValues)] };
  if (!Number.isInteger(r.tokensPerPlayer) || r.tokensPerPlayer < 1 || r.tokensPerPlayer > 4) {
    throw new Error('tokensPerPlayer must be an integer between 1 and 4');
  }
  if (r.releaseValues.length === 0 || r.releaseValues.some((v) => !Number.isInteger(v) || v < 1 || v > 6)) {
    throw new Error('releaseValues must contain dice values 1–6');
  }
  if (!Number.isInteger(r.maxConsecutiveSixes) || r.maxConsecutiveSixes < 0 || r.maxConsecutiveSixes > 6) {
    throw new Error('maxConsecutiveSixes must be 0–6');
  }
  if (r.endCondition !== 'first_finisher' && r.endCondition !== 'all_but_one') {
    throw new Error('endCondition must be first_finisher or all_but_one');
  }
  return r;
}

export function isSafeCell(abs: number, rules: RulesConfig): boolean {
  return (rules.startCellsSafe && START_CELLS.includes(abs)) || (rules.starCellsSafe && STAR_CELLS.includes(abs));
}
