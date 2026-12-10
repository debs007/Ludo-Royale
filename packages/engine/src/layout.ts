import { BASE, COLORS, FINISH, LAST_TRACK_PROGRESS, START_OFFSET, TRACK_LENGTH, type Color } from './constants';

/**
 * 15×15 board layout in grid units (x = column, y = row, 0,0 = top-left).
 * Values are cell *centres* (x + 0.5). Rendering-agnostic: the Three.js client maps these to world space.
 *
 *   red    = top-left base,     start (1,6)
 *   green  = top-right base,    start (8,1)
 *   yellow = bottom-right base, start (13,8)
 *   blue   = bottom-left base,  start (6,13)
 */
export interface GridPoint {
  x: number;
  y: number;
}

function buildTrack(): GridPoint[] {
  const cells: [number, number][] = [];
  for (let x = 1; x <= 5; x++) cells.push([x, 6]);
  for (let y = 5; y >= 0; y--) cells.push([6, y]);
  cells.push([7, 0], [8, 0]);
  for (let y = 1; y <= 5; y++) cells.push([8, y]);
  for (let x = 9; x <= 14; x++) cells.push([x, 6]);
  cells.push([14, 7], [14, 8]);
  for (let x = 13; x >= 9; x--) cells.push([x, 8]);
  for (let y = 9; y <= 14; y++) cells.push([8, y]);
  cells.push([7, 14], [6, 14]);
  for (let y = 13; y >= 9; y--) cells.push([6, y]);
  for (let x = 5; x >= 0; x--) cells.push([x, 8]);
  cells.push([0, 7], [0, 6]);
  if (cells.length !== TRACK_LENGTH) throw new Error('Track layout must have 52 cells');
  return cells.map(([x, y]) => ({ x: x + 0.5, y: y + 0.5 }));
}

/** Main track cells indexed by absolute track index. */
export const TRACK_CELLS: readonly GridPoint[] = buildTrack();

/** Home column cells per colour (progress 51..55). */
export const HOME_COLUMN_CELLS: Record<Color, GridPoint[]> = {
  red: [1, 2, 3, 4, 5].map((x) => ({ x: x + 0.5, y: 7.5 })),
  green: [1, 2, 3, 4, 5].map((y) => ({ x: 7.5, y: y + 0.5 })),
  yellow: [13, 12, 11, 10, 9].map((x) => ({ x: x + 0.5, y: 7.5 })),
  blue: [13, 12, 11, 10, 9].map((y) => ({ x: 7.5, y: y + 0.5 })),
};

/** Finish spot inside the centre triangle of each colour. */
export const FINISH_CELLS: Record<Color, GridPoint> = {
  red: { x: 6.6, y: 7.5 },
  green: { x: 7.5, y: 6.6 },
  yellow: { x: 8.4, y: 7.5 },
  blue: { x: 7.5, y: 8.4 },
};

/** Base quadrant origin (top-left cell of the 6×6 yard). */
export const BASE_ORIGIN: Record<Color, GridPoint> = {
  red: { x: 0, y: 0 },
  green: { x: 9, y: 0 },
  yellow: { x: 9, y: 9 },
  blue: { x: 0, y: 9 },
};

export function baseSlot(color: Color, tokenIndex: number): GridPoint {
  const o = BASE_ORIGIN[color];
  const dx = tokenIndex % 2 === 0 ? 2 : 4;
  const dy = tokenIndex < 2 ? 2 : 4;
  return { x: o.x + dx, y: o.y + dy };
}

/** Grid position of a token given its relative progress. */
export function tokenGridPosition(color: Color, progress: number, tokenIndex: number): GridPoint {
  if (progress === BASE) return baseSlot(color, tokenIndex);
  if (progress === FINISH) return FINISH_CELLS[color];
  if (progress <= LAST_TRACK_PROGRESS) return TRACK_CELLS[(START_OFFSET[color] + progress) % TRACK_LENGTH];
  return HOME_COLUMN_CELLS[color][progress - LAST_TRACK_PROGRESS - 1];
}

/** Colour that owns a given absolute track index as its start cell, if any. */
export function startCellColor(abs: number): Color | null {
  return COLORS.find((c) => START_OFFSET[c] === abs) ?? null;
}
