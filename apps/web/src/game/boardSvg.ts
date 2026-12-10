import { BASE_ORIGIN, COLORS, HOME_COLUMN_CELLS, START_OFFSET, STAR_CELLS, TRACK_CELLS, baseSlot, type Color } from '@ludo/engine';
import { COLOR_STOPS, spreadSlot } from './palette';

/**
 * Builds the static 2D board as one SVG (15×15 grid units + rim). Drawn once per match, so the
 * gradients and drop shadows cost nothing during play.
 */
const f = (n: number) => +n.toFixed(3);

function star(cx: number, cy: number, r1: number, r2: number) {
  const pts: string[] = [];
  for (let k = 0; k < 10; k++) {
    const r = k % 2 === 0 ? r1 : r2;
    const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
    pts.push(`${f(cx + Math.cos(a) * r)},${f(cy + Math.sin(a) * r)}`);
  }
  return pts.join(' ');
}

function defs() {
  const grads = COLORS.map((c) => {
    const s = COLOR_STOPS[c];
    return `
    <linearGradient id="c-${c}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${s.light}"/><stop offset=".55" stop-color="${s.base}"/><stop offset="1" stop-color="${s.dark}"/></linearGradient>
    <radialGradient id="yard-${c}" cx=".3" cy=".25" r=".95"><stop offset="0" stop-color="${s.light}"/><stop offset=".55" stop-color="${s.base}"/><stop offset="1" stop-color="${s.dark}"/></radialGradient>`;
  }).join('');
  return `<defs>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFF3A8"/><stop offset=".45" stop-color="#FFD000"/><stop offset="1" stop-color="#D99600"/></linearGradient>
    <linearGradient id="goldEdge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF9D6"/><stop offset="1" stop-color="#B57C00"/></linearGradient>
    <radialGradient id="cream" cx=".5" cy=".45" r=".75"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#FFF4D2"/></radialGradient>
    <linearGradient id="cell" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#FFF3D6"/></linearGradient>
    <pattern id="dots" width=".5" height=".5" patternUnits="userSpaceOnUse"><circle cx=".25" cy=".25" r=".055" fill="#FFFFFF" opacity=".35"/></pattern>
    <filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy=".07" stdDeviation=".07" flood-color="#3A2600" flood-opacity=".3"/></filter>
    <filter id="shSoft" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy=".03" stdDeviation=".035" flood-color="#3A2600" flood-opacity=".22"/></filter>
    ${grads}
  </defs>`;
}

function yard(c: Color) {
  const o = BASE_ORIGIN[c];
  const s = COLOR_STOPS[c];
  const slots = [0, 1, 2, 3]
    .map((i) => {
      const p = spreadSlot(baseSlot(c, i), o);
      return `<circle cx="${p.x}" cy="${p.y}" r=".66" fill="#FFFFFF" stroke="${s.base}" stroke-width=".12" filter="url(#shSoft)"/>
        <circle cx="${p.x}" cy="${p.y}" r=".46" fill="${s.tint}"/>
        <circle cx="${p.x}" cy="${p.y}" r=".46" fill="none" stroke="${s.light}" stroke-width=".05" stroke-dasharray=".12 .1"/>`;
    })
    .join('');
  return `<g>
    <rect x="${o.x + 0.1}" y="${o.y + 0.1}" width="5.8" height="5.8" rx=".55" fill="url(#yard-${c})" filter="url(#sh)"/>
    <rect x="${o.x + 0.1}" y="${o.y + 0.1}" width="5.8" height="5.8" rx=".55" fill="url(#dots)"/>
    <rect x="${o.x + 0.1}" y="${o.y + 0.1}" width="5.8" height="5.8" rx=".55" fill="none" stroke="${s.dark}" stroke-opacity=".35" stroke-width=".05"/>
    <rect x="${o.x + 0.85}" y="${o.y + 0.85}" width="4.3" height="4.3" rx=".75" fill="#FFFFFF" filter="url(#sh)"/>
    <rect x="${o.x + 1.05}" y="${o.y + 1.05}" width="3.9" height="3.9" rx=".6" fill="${s.tint}"/>
    ${slots}
  </g>`;
}

function cell(x: number, y: number, fill: string, stroke = '#E8D7A6') {
  return `<rect x="${f(x - 0.45)}" y="${f(y - 0.45)}" width=".9" height=".9" rx=".14" fill="${fill}" stroke="${stroke}" stroke-width=".035"/>`;
}

function arrow(x: number, y: number, angleDeg: number) {
  return `<path d="M-.22 -.2 L.2 0 L-.22 .2 L-.12 0 Z" fill="#FFFFFF" transform="translate(${f(x)} ${f(y)}) rotate(${f(angleDeg)})"/>`;
}

export function buildBoardSvg(rotationDeg: number): string {
  const startOwner = new Map(COLORS.map((c) => [START_OFFSET[c], c] as const));
  const track = TRACK_CELLS.map((p, abs) => {
    const owner = startOwner.get(abs);
    if (owner) {
      const n = TRACK_CELLS[(abs + 1) % TRACK_CELLS.length];
      return cell(p.x, p.y, `url(#c-${owner})`, COLOR_STOPS[owner].dark) + arrow(p.x, p.y, (Math.atan2(n.y - p.y, n.x - p.x) * 180) / Math.PI);
    }
    const c = cell(p.x, p.y, 'url(#cell)');
    return STAR_CELLS.includes(abs) ? c + `<polygon points="${star(p.x, p.y, 0.34, 0.15)}" fill="url(#gold)" stroke="#C88A00" stroke-width=".03" stroke-linejoin="round"/>` : c;
  }).join('');
  const lanes = COLORS.map((c) => HOME_COLUMN_CELLS[c].map((p) => cell(p.x, p.y, `url(#c-${c})`, COLOR_STOPS[c].dark)).join('')).join('');
  const tri = (c: Color, pts: [number, number][]) => `<polygon points="${pts.map((p) => p.join(',')).join(' ')}" fill="url(#c-${c})" stroke="#FFFFFF" stroke-width=".06" stroke-linejoin="round"/>`;
  const crown = `<g transform="translate(7.5 7.5)" filter="url(#sh)">
      <circle r=".78" fill="url(#gold)" stroke="#FFFFFF" stroke-width=".08"/>
      <circle r=".62" fill="none" stroke="#C88A00" stroke-width=".03"/>
      <path d="M-.38 .18 L-.42 -.2 L-.2 .0 L0 -.3 L.2 0 L.42 -.2 L.38 .18 Z" fill="#FFFFFF" stroke="#C88A00" stroke-width=".03" stroke-linejoin="round"/>
      <rect x="-.38" y=".22" width=".76" height=".1" rx=".04" fill="#FFFFFF"/>
    </g>`;

  return `<svg class="ludo-board" viewBox="-0.5 -0.5 16 16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" shape-rendering="geometricPrecision">
  ${defs()}
  <g transform="rotate(${rotationDeg} 7.5 7.5)">
    <rect x="-.46" y="-.46" width="15.92" height="15.92" rx=".62" fill="url(#gold)"/>
    <rect x="-.46" y="-.46" width="15.92" height="15.92" rx=".62" fill="none" stroke="url(#goldEdge)" stroke-width=".07"/>
    <rect x="-.2" y="-.2" width="15.4" height="15.4" rx=".42" fill="#8A5A00" opacity=".28"/>
    <rect x="-.13" y="-.13" width="15.26" height="15.26" rx=".34" fill="url(#cream)"/>
    ${COLORS.map(yard).join('')}
    ${track}${lanes}
    ${tri('red', [[6, 6], [6, 9], [7.5, 7.5]])}${tri('green', [[6, 6], [9, 6], [7.5, 7.5]])}${tri('yellow', [[9, 6], [9, 9], [7.5, 7.5]])}${tri('blue', [[6, 9], [9, 9], [7.5, 7.5]])}
    ${crown}
  </g>
</svg>`;
}

/** Shared gradients for the pawn tokens (referenced by url(#pawn-<color>)). */
export function pawnDefsSvg(): string {
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${COLORS.map((c) => {
    const s = COLOR_STOPS[c];
    return `<linearGradient id="pawn-${c}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${s.light}"/><stop offset=".5" stop-color="${s.base}"/><stop offset="1" stop-color="${s.dark}"/></linearGradient>
      <radialGradient id="pawn-core-${c}" cx=".35" cy=".35" r=".8"><stop offset="0" stop-color="${s.light}"/><stop offset="1" stop-color="${s.dark}"/></radialGradient>`;
  }).join('')}</defs></svg>`;
}

export function pawnSvg(c: Color): string {
  return `<svg viewBox="0 0 40 52" width="100%" height="100%" aria-hidden="true">
    <ellipse cx="20" cy="48.6" rx="10.5" ry="3" fill="rgba(0,0,0,.3)"/>
    <path d="M20 47 C13 38.5 5 30.5 5 19.5 A15 15 0 1 1 35 19.5 C35 30.5 27 38.5 20 47 Z" fill="url(#pawn-${c})" stroke="#FFFFFF" stroke-width="2.6" stroke-linejoin="round"/>
    <circle cx="20" cy="19.5" r="8.2" fill="#FFFFFF"/>
    <circle cx="20" cy="19.5" r="5.2" fill="url(#pawn-core-${c})"/>
    <ellipse cx="13.5" cy="11.5" rx="5" ry="2.8" fill="#FFFFFF" opacity=".55" transform="rotate(-32 13.5 11.5)"/>
  </svg>`;
}
