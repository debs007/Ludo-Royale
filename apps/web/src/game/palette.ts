import type { Color, GridPoint } from '@ludo/engine';

/** Vibrant player colours: light / base / dark stops for gradients, plus a soft yard tint. */
export const COLOR_STOPS: Record<Color, { light: string; base: string; dark: string; tint: string }> = {
  red: { light: '#FF8A94', base: '#F0414F', dark: '#B81B2B', tint: '#FFE4E7' },
  green: { light: '#6BE79A', base: '#1FB85A', dark: '#0C8139', tint: '#DDF8E8' },
  yellow: { light: '#FFE27A', base: '#FFC21A', dark: '#D98E00', tint: '#FFF4C7' },
  blue: { light: '#7DB8FF', base: '#2F86F0', dark: '#1250BF', tint: '#DDEBFF' },
};

/** Flat colour for UI chips, panel rings and particles. */
export const LUDO_COLORS: Record<Color, string> = {
  red: COLOR_STOPS.red.base,
  green: COLOR_STOPS.green.base,
  yellow: COLOR_STOPS.yellow.base,
  blue: COLOR_STOPS.blue.base,
};

/** Clockwise rotation (degrees) that puts each colour's yard at the bottom-left of the screen. */
export const ROTATION_FOR: Record<Color, 0 | 90 | 180 | 270> = { blue: 0, yellow: 90, green: 180, red: 270 };

/** Yard slots are drawn a little further from the yard centre than the engine's layout, leaving room for the dice. */
export const SLOT_SPREAD = 1.22;
export function spreadSlot(p: GridPoint, origin: GridPoint): GridPoint {
  const cx = origin.x + 3;
  const cy = origin.y + 3;
  return { x: cx + (p.x - cx) * SLOT_SPREAD, y: cy + (p.y - cy) * SLOT_SPREAD };
}

/** Rotate a grid point (0..15 space) clockwise around the board centre. */
export function rotateGrid(p: GridPoint, deg: number): GridPoint {
  let { x, y } = p;
  for (let i = 0; i < ((deg / 90) % 4 + 4) % 4; i++) [x, y] = [15 - y, x];
  return { x, y };
}
