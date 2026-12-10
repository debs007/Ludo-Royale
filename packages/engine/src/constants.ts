/**
 * Board geometry for a standard 15x15 Ludo board.
 *
 * Token position is stored as *relative progress* from the owner's start cell:
 *   BASE (-1)          token waiting in the yard
 *   0 .. 50            main track (51 cells, start cell = 0)
 *   51 .. 55           the colour's private home column (5 cells)
 *   56 (FINISH)        token has reached the centre
 */
export const COLORS = ['red', 'green', 'yellow', 'blue'] as const;
export type Color = (typeof COLORS)[number];

export const TRACK_LENGTH = 52;
export const LAST_TRACK_PROGRESS = 50;
export const HOME_COLUMN_LENGTH = 5;
export const FINISH = 56;
export const BASE = -1;

/** Absolute track index of each colour's start cell (clockwise red → green → yellow → blue). */
export const START_OFFSET: Record<Color, number> = { red: 0, green: 13, yellow: 26, blue: 39 };

/** Star (safe) cells are 8 steps after each start cell. */
export const STAR_STEP = 8;

export const START_CELLS: readonly number[] = COLORS.map((c) => START_OFFSET[c]);
export const STAR_CELLS: readonly number[] = COLORS.map((c) => (START_OFFSET[c] + STAR_STEP) % TRACK_LENGTH);

/** Colour assignment by player count; 2-player games use opposite corners. */
export function colorsForPlayerCount(count: number): Color[] {
  switch (count) {
    case 2:
      return ['red', 'yellow'];
    case 3:
      return ['red', 'green', 'yellow'];
    case 4:
      return ['red', 'green', 'yellow', 'blue'];
    default:
      throw new Error(`Unsupported player count: ${count}`);
  }
}

/** Absolute main-track cell for a token, or null when it is in base, home column or finished. */
export function absoluteCell(color: Color, progress: number): number | null {
  if (progress < 0 || progress > LAST_TRACK_PROGRESS) return null;
  return (START_OFFSET[color] + progress) % TRACK_LENGTH;
}
