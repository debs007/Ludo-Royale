import { BASE_ORIGIN, FINISH_CELLS, TRACK_CELLS, type Color, type GameEvent, type GridPoint, type PublicGameState } from '@ludo/engine';
import { buildBoardSvg, pawnDefsSvg } from './boardSvg';
import { Dice3D } from './Dice3D';
import { LUDO_COLORS, ROTATION_FOR, rotateGrid } from './palette';
import { Tokens2D, type Geometry } from './Tokens2D';
import './board2d.css';

export interface ControllerOptions {
  container: HTMLElement;
  seatColors: Color[];
  mySeat: number | null;
  tokensPerPlayer: number;
  animation: { diceRollMs: number; tokenStepMs: number };
  onTokenTap: (tokenIndex: number) => void;
  onDiceTap: () => void;
  onBusyChange?: (busy: boolean) => void;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 2D board renderer + 3D dice. It never decides outcomes: it animates the events the server sent,
 * in order, then reconciles to the server's state snapshot.
 */
export class GameController {
  private root: HTMLDivElement;
  private fx: HTMLDivElement;
  private tokens: Tokens2D;
  private dice: Dice3D;
  private geo: Geometry;
  private rotation: number;
  private queue: { events: GameEvent[]; game: PublicGameState }[] = [];
  private processing = false;
  private game: PublicGameState | null = null;
  private interactive = { canRoll: false, movable: [] as number[] };
  private ro: ResizeObserver;
  private disposed = false;
  private readonly reduced = reducedMotion();
  private readonly lowFx = this.reduced || localStorage.getItem('ludo.effects') === 'reduced' || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4) <= 2;

  constructor(private opts: ControllerOptions) {
    const myColor = opts.mySeat !== null ? opts.seatColors[opts.mySeat] : 'blue';
    this.rotation = ROTATION_FOR[myColor];
    this.root = document.createElement('div');
    this.root.className = `ludo-root${this.lowFx ? ' fx-reduced' : ''}`;
    this.root.innerHTML = `${pawnDefsSvg()}${buildBoardSvg(this.rotation)}<div class="ludo-layer turn"><div class="yard-glow"></div></div><div class="ludo-layer tokens"></div><div class="ludo-layer fx"></div>`;
    this.fx = this.root.querySelector('.fx')!;
    opts.container.appendChild(this.root);
    const self = this;
    this.geo = {
      unit: 20,
      toPx(p: GridPoint) {
        const r = rotateGrid(p, self.rotation);
        return { x: (r.x + 0.5) * this.unit, y: (r.y + 0.5) * this.unit };
      },
    };
    this.tokens = new Tokens2D(this.root.querySelector('.tokens')!, opts.seatColors, opts.tokensPerPlayer, this.geo);
    this.dice = new Dice3D(() => opts.onDiceTap());
    this.root.appendChild(this.dice.el);
    this.root.addEventListener('pointerdown', this.onPointer);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(opts.container);
    this.resize();
  }

  get busy() {
    return this.processing;
  }

  private resize() {
    const w = this.opts.container.clientWidth;
    const h = this.opts.container.clientHeight;
    const size = Math.max(160, Math.floor(Math.min(w, h)));
    this.root.style.width = `${size}px`;
    this.root.style.height = `${size}px`;
    this.geo.unit = size / 16;
    this.tokens.resize();
    this.dice.setSize(Math.round(this.geo.unit * 1.5));
    if (this.game) {
      const y = this.yard(this.game.currentSeat);
      this.dice.place(y.x, y.y);
      this.markTurn(this.game.currentSeat);
    }
  }

  /** Glowing outline around the yard of the player whose turn it is. */
  private markTurn(seat: number) {
    const g = this.root.querySelector<HTMLElement>('.yard-glow')!;
    const o = BASE_ORIGIN[this.opts.seatColors[seat]];
    const a = this.geo.toPx({ x: o.x, y: o.y });
    const b = this.geo.toPx({ x: o.x + 6, y: o.y + 6 });
    const u = this.geo.unit;
    Object.assign(g.style, {
      // the yard panel is drawn inset 0.1 cells from its 6×6 grid square
      left: `${Math.min(a.x, b.x) + u * 0.1}px`,
      top: `${Math.min(a.y, b.y) + u * 0.1}px`,
      width: `${u * 5.8}px`,
      height: `${u * 5.8}px`,
      borderRadius: `${u * 0.6}px`,
      '--glow': LUDO_COLORS[this.opts.seatColors[seat]],
    } as Partial<CSSStyleDeclaration>);
  }

  private yard(seat: number) {
    const o = BASE_ORIGIN[this.opts.seatColors[seat]];
    return this.geo.toPx({ x: o.x + 3, y: o.y + 3 });
  }

  /** Throw direction: from the outside corner of the yard toward its centre. */
  private throwFrom(seat: number) {
    const y = this.yard(seat);
    const c = this.geo.unit * 8;
    const dx = y.x - c;
    const dy = y.y - c;
    const len = Math.hypot(dx, dy) || 1;
    const k = this.geo.unit * 2.4;
    return { x: (dx / len) * k, y: (dy / len) * k };
  }

  init(game: PublicGameState, intro = false) {
    this.game = game;
    this.tokens.sync(game.players);
    const y = this.yard(game.currentSeat);
    this.dice.place(y.x, y.y);
    this.markTurn(game.currentSeat);
    if (game.dice) this.dice.setFace(game.dice);
    if (intro && !this.reduced) {
      this.root.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(.92)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }], { duration: 450, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
    }
  }

  push(events: GameEvent[], game: PublicGameState) {
    this.queue.push({ events, game });
    void this.process();
  }

  private burst(p: GridPoint, colors: string[], count: number, spread = 1.6) {
    if (this.lowFx || this.queue.length > 3) return;
    const { x, y } = this.geo.toPx(p);
    const u = this.geo.unit;
    for (let i = 0; i < count; i++) {
      const s = document.createElement('span');
      s.className = 'ludo-spark';
      const size = u * (0.12 + Math.random() * 0.16);
      Object.assign(s.style, { width: `${size}px`, height: `${size}px`, left: `${x - size / 2}px`, top: `${y - size / 2}px`, background: colors[i % colors.length] });
      this.fx.appendChild(s);
      const a = Math.random() * Math.PI * 2;
      const dist = u * spread * (0.4 + Math.random() * 0.6);
      s.animate(
        [
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${Math.cos(a) * dist}px, ${Math.sin(a) * dist - u * 0.4}px) scale(.2)`, opacity: 0 },
        ],
        { duration: 600 + Math.random() * 350, easing: 'cubic-bezier(.15,.7,.3,1)' },
      ).finished.then(() => s.remove(), () => s.remove());
    }
  }

  private shockwave(p: GridPoint, color: string) {
    if (this.lowFx) return;
    const { x, y } = this.geo.toPx(p);
    const u = this.geo.unit;
    const r = document.createElement('span');
    r.className = 'ludo-wave';
    Object.assign(r.style, { left: `${x - u}px`, top: `${y - u}px`, width: `${u * 2}px`, height: `${u * 2}px`, borderColor: color });
    this.fx.appendChild(r);
    r.animate([{ transform: 'scale(.2)', opacity: 1 }, { transform: 'scale(1.4)', opacity: 0 }], { duration: 550, easing: 'ease-out' }).finished.then(() => r.remove(), () => r.remove());
  }

  private async process() {
    if (this.processing) return;
    this.processing = true;
    this.opts.onBusyChange?.(true);
    this.applyInteractive();
    const step = this.opts.animation.tokenStepMs;
    while (this.queue.length && !this.disposed) {
      // Fall-behind protection (e.g. app was backgrounded): skip animations, keep correctness.
      const skip = this.queue.length > 3;
      this.tokens.speed = skip ? 0 : this.reduced ? 0.5 : 1;
      const batch = this.queue.shift()!;
      for (const e of batch.events) {
        if (this.disposed) return;
        switch (e.type) {
          case 'dice_rolled':
            if (e.seat === this.opts.mySeat) navigator.vibrate?.(25);
            if (skip) this.dice.setFace(e.value);
            else await this.dice.roll(e.value, this.reduced ? 450 : this.opts.animation.diceRollMs, this.throwFrom(e.seat));
            break;
          case 'no_moves':
          case 'turn_forfeited':
            if (!skip) await sleep(450);
            break;
          case 'token_moved':
            await this.tokens.move(e.seat, e.tokenIndex, e.path, step);
            break;
          case 'token_captured': {
            const p = TRACK_CELLS[e.cell];
            this.shockwave(p, LUDO_COLORS[this.opts.seatColors[e.bySeat]]);
            this.burst(p, [LUDO_COLORS[this.opts.seatColors[e.bySeat]], '#FFE600', '#FFFFFF'], 18);
            navigator.vibrate?.([20, 40, 20]);
            await this.tokens.capture(e.seat, e.tokenIndex);
            break;
          }
          case 'token_finished':
            this.burst(FINISH_CELLS[this.opts.seatColors[e.seat]], ['#FFD500', '#FFFFFF', LUDO_COLORS[this.opts.seatColors[e.seat]]], 16, 1.2);
            break;
          case 'player_forfeited':
            await this.tokens.remove(e.seat);
            break;
          case 'turn_changed': {
            const y = this.yard(e.seat);
            this.dice.place(y.x, y.y, !skip);
            this.markTurn(e.seat);
            if (!skip) await sleep(this.reduced ? 120 : 320);
            break;
          }
          case 'game_over':
            this.burst({ x: 7.5, y: 7.5 }, ['#FFE600', '#FFD500', '#1FB85A', '#FFFFFF', '#F0414F', '#2F86F0'], 40, 3);
            break;
          default:
            break;
        }
      }
      this.game = batch.game;
      this.reconcile(batch.game);
    }
    this.tokens.speed = 1;
    this.processing = false;
    this.opts.onBusyChange?.(false);
    this.applyInteractive();
  }

  /** If the animated view ever drifts from the server state, snap to the server. */
  private reconcile(game: PublicGameState) {
    const drift = game.players.some((p) => p.tokens.some((prog, i) => this.tokens.get(p.seat, i)?.progress !== prog));
    if (drift) this.tokens.sync(game.players);
  }

  setInteractive(canRoll: boolean, movable: number[]) {
    this.interactive = { canRoll, movable };
    this.applyInteractive();
  }

  private applyInteractive() {
    const idle = !this.processing;
    this.dice.setEnabled(idle && this.interactive.canRoll);
    this.tokens.setHighlight(idle && this.opts.mySeat !== null ? this.interactive.movable : [], this.opts.mySeat ?? -1);
  }

  private onPointer = (ev: PointerEvent) => {
    if (this.processing || this.opts.mySeat === null) return;
    const tokenEl = (ev.target as HTMLElement).closest<HTMLElement>('.ludo-token.movable');
    if (tokenEl && Number(tokenEl.dataset.seat) === this.opts.mySeat) {
      this.opts.onTokenTap(Number(tokenEl.dataset.index));
      return;
    }
    const rect = this.root.getBoundingClientRect();
    const idx = this.tokens.nearestMovable(this.opts.mySeat, ev.clientX - rect.left, ev.clientY - rect.top);
    if (idx !== null) this.opts.onTokenTap(idx);
  };

  dispose() {
    this.disposed = true;
    this.ro.disconnect();
    this.root.removeEventListener('pointerdown', this.onPointer);
    this.root.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    this.root.remove();
  }
}
