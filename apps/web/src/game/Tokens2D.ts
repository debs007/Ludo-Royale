import { BASE, BASE_ORIGIN, FINISH, tokenGridPosition, type Color, type GridPoint } from '@ludo/engine';
import { spreadSlot } from './palette';
import { pawnSvg } from './boardSvg';

export interface Geometry {
  /** Board pixels per grid unit. */
  unit: number;
  /** Grid point (unrotated board space) → board pixels (rotation applied). */
  toPx(p: GridPoint): { x: number; y: number };
}

interface Tok {
  seat: number;
  index: number;
  color: Color;
  progress: number;
  el: HTMLDivElement;
  inner: HTMLDivElement;
  x: number;
  y: number;
  scale: number;
  busy: boolean;
}

/** DOM pawns positioned with composited transforms; hop, capture and finish animations via WAAPI. */
export class Tokens2D {
  readonly tokens: Tok[] = [];
  speed = 1;

  constructor(private layer: HTMLElement, seatColors: Color[], tokensPerPlayer: number, private geo: Geometry) {
    seatColors.forEach((color, seat) => {
      for (let index = 0; index < tokensPerPlayer; index++) {
        const el = document.createElement('div');
        el.className = `ludo-token c-${color}`;
        el.dataset.seat = String(seat);
        el.dataset.index = String(index);
        el.innerHTML = `<div class="ring"></div><div class="inner">${pawnSvg(color)}</div><div class="pointer"></div>`;
        layer.appendChild(el);
        this.tokens.push({ seat, index, color, progress: BASE, el, inner: el.querySelector('.inner')!, x: 0, y: 0, scale: 1, busy: false });
      }
    });
  }

  get(seat: number, index: number) {
    return this.tokens.find((t) => t.seat === seat && t.index === index)!;
  }

  private size() {
    const w = this.geo.unit * 1.04;
    return { w, h: w * 1.3 };
  }

  private transform(x: number, y: number, scale: number, lift = 0) {
    const { w, h } = this.size();
    return `translate3d(${x - w / 2}px, ${y - h * 0.86 - lift}px, 0) scale(${scale})`;
  }

  private anchor(t: Tok, progress = t.progress) {
    const p = tokenGridPosition(t.color, progress, t.index);
    return this.geo.toPx(progress === BASE ? spreadSlot(p, BASE_ORIGIN[t.color]) : p);
  }

  private place(t: Tok, x: number, y: number, scale: number) {
    t.x = x;
    t.y = y;
    t.scale = scale;
    t.el.style.transform = this.transform(x, y, scale);
    t.el.style.zIndex = String(10 + Math.round(y));
  }

  resize() {
    const { w, h } = this.size();
    for (const t of this.tokens) {
      t.el.style.width = `${w}px`;
      t.el.style.height = `${h}px`;
    }
    this.layout();
  }

  /** Spread tokens that share a cell so each stays visible and tappable. */
  layout() {
    const groups = new Map<string, Tok[]>();
    for (const t of this.tokens) {
      if (t.busy) continue;
      const a = this.anchor(t);
      if (t.progress === BASE) {
        this.place(t, a.x, a.y, 1);
        continue;
      }
      const key = `${Math.round(a.x)},${Math.round(a.y)}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    const u = this.geo.unit;
    for (const list of groups.values()) {
      const a = this.anchor(list[0]);
      const finished = list[0].progress === FINISH;
      if (list.length === 1) {
        this.place(list[0], a.x, a.y, finished ? 0.62 : 1);
        continue;
      }
      const r = u * (finished ? 0.2 : 0.17);
      list.forEach((t, i) => {
        const ang = (i / list.length) * Math.PI * 2 - Math.PI / 4;
        this.place(t, a.x + Math.cos(ang) * r, a.y + Math.sin(ang) * r * 0.8, finished ? 0.55 : 0.74);
      });
    }
  }

  sync(players: { seat: number; tokens: number[]; active: boolean }[]) {
    for (const p of players) {
      p.tokens.forEach((prog, i) => {
        const t = this.get(p.seat, i);
        if (!t) return;
        t.progress = prog;
        t.el.style.display = !p.active && prog === BASE ? 'none' : '';
      });
    }
    this.layout();
  }

  private ms(n: number) {
    return Math.max(0, n * this.speed);
  }

  /** Hop cell by cell along the server-provided path. */
  async move(seat: number, index: number, path: number[], stepMs: number) {
    const t = this.get(seat, index);
    t.busy = true;
    t.el.classList.add('moving');
    const u = this.geo.unit;
    for (const prog of path) {
      const from = { x: t.x, y: t.y };
      const to = this.anchor(t, prog);
      const release = t.progress === BASE;
      const d = this.ms(release ? stepMs * 2.4 : stepMs);
      if (d > 0) {
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        await t.el
          .animate(
            [
              { transform: this.transform(from.x, from.y, t.scale) },
              { transform: this.transform(mid.x, mid.y, 1.22, u * (release ? 0.9 : 0.42)) },
              { transform: this.transform(to.x, to.y, 1) },
            ],
            { duration: d, easing: 'ease-in-out' },
          )
          .finished.catch(() => undefined);
      }
      this.place(t, to.x, to.y, 1);
      t.progress = prog;
    }
    if (this.speed > 0) t.inner.animate([{ transform: 'scale(1.15, .8)' }, { transform: 'scale(.95, 1.06)' }, { transform: 'scale(1,1)' }], { duration: this.ms(220), easing: 'ease-out' });
    t.el.classList.remove('moving');
    t.busy = false;
    this.layout();
  }

  /** Captured pawn spins and flies back to its yard. */
  async capture(seat: number, index: number) {
    const t = this.get(seat, index);
    t.busy = true;
    const from = { x: t.x, y: t.y };
    t.progress = BASE;
    const to = this.anchor(t);
    const d = this.ms(700);
    if (d > 0) {
      const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      t.inner.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(720deg)' }], { duration: d, easing: 'ease-in-out' });
      await t.el
        .animate(
          [
            { transform: this.transform(from.x, from.y, t.scale), filter: 'brightness(1)' },
            { transform: this.transform(mid.x, mid.y, 1.5, this.geo.unit * 2), filter: 'brightness(1.4)' },
            { transform: this.transform(to.x, to.y, 1), filter: 'brightness(1)' },
          ],
          { duration: d, easing: 'ease-in-out' },
        )
        .finished.catch(() => undefined);
    }
    t.busy = false;
    this.layout();
  }

  async remove(seat: number) {
    const list = this.tokens.filter((t) => t.seat === seat);
    await Promise.all(list.map((t) => t.inner.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.3)' }], { duration: this.ms(400), fill: 'forwards' }).finished.catch(() => undefined)));
    list.forEach((t) => {
      t.progress = BASE;
      t.el.style.display = 'none';
    });
  }

  setHighlight(indices: number[], seat: number) {
    for (const t of this.tokens) t.el.classList.toggle('movable', t.seat === seat && indices.includes(t.index));
  }

  /** Nearest movable token of `seat` to a board-pixel point (generous touch target). */
  nearestMovable(seat: number, x: number, y: number) {
    let best: { index: number; d: number } | null = null;
    for (const t of this.tokens) {
      if (t.seat !== seat || !t.el.classList.contains('movable')) continue;
      const d = Math.hypot(t.x - x, t.y - this.geo.unit * 0.3 - y);
      if (d < this.geo.unit * 1.1 && (!best || d < best.d)) best = { index: t.index, d };
    }
    return best?.index ?? null;
  }
}
