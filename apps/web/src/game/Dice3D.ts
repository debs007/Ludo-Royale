/**
 * A real 3D dice built from CSS 3D transforms (six pip faces + an inner core so no gaps show while
 * tumbling). The roll is a throw arc with bounces and a multi-axis spin that lands exactly on the
 * server's value. No WebGL needed.
 */
const PIPS: Record<number, number[]> = { 1: [4], 2: [2, 6], 3: [2, 4, 6], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
// Face placement and the cube rotation (rotateX, rotateY) that brings each value to the front.
const FACES: { v: number; place: string; show: [number, number] }[] = [
  { v: 1, place: 'rotateY(0deg)', show: [0, 0] },
  { v: 6, place: 'rotateY(180deg)', show: [0, 180] },
  { v: 3, place: 'rotateY(90deg)', show: [0, -90] },
  { v: 4, place: 'rotateY(-90deg)', show: [0, 90] },
  { v: 2, place: 'rotateX(90deg)', show: [-90, 0] },
  { v: 5, place: 'rotateX(-90deg)', show: [90, 0] },
];

/** Resting tilt: the rolled value faces up while two side faces stay visible, so it reads as a solid cube. */
const REST_TILT = { x: -17, y: 19 };

export class Dice3D {
  readonly el: HTMLDivElement;
  private mover: HTMLDivElement;
  private cube: HTMLDivElement;
  private shadow: HTMLDivElement;
  private angles = { x: -18, y: 24, z: 0 };
  private pos = { x: 0, y: 0 };
  private size = 40;
  value = 6;

  constructor(onTap: () => void) {
    this.el = document.createElement('div');
    this.el.className = 'ludo-dice disabled';
    this.el.setAttribute('role', 'button');
    this.el.setAttribute('aria-label', 'Roll the dice');
    const faces = FACES.map(
      (f) => `<div class="dice-face" style="transform:${f.place} translateZ(calc(var(--d) / 2))">${Array.from({ length: 9 }, (_, i) => `<span class="pip${PIPS[f.v].includes(i) ? ' on' : ''}${f.v === 1 ? ' one' : ''}"></span>`).join('')}</div>`,
    ).join('');
    const core = FACES.map((f) => `<div class="dice-core" style="transform:${f.place} translateZ(calc(var(--d) / 2 - 1.5px))"></div>`).join('');
    this.el.innerHTML = `<div class="dice-shadow"></div><div class="dice-glow"></div><div class="dice-mover"><div class="dice-bob"><div class="dice-cube">${core}${faces}</div></div></div>`;
    this.mover = this.el.querySelector('.dice-mover')!;
    this.cube = this.el.querySelector('.dice-cube')!;
    this.shadow = this.el.querySelector('.dice-shadow')!;
    this.el.addEventListener('pointerdown', (e) => {
      if (this.el.classList.contains('ready')) {
        e.stopPropagation();
        onTap();
      }
    });
    this.applyAngles();
  }

  private applyAngles() {
    this.cube.style.transform = this.cubeTransform(this.angles);
  }

  private cubeTransform(a: { x: number; y: number; z: number }) {
    return `rotateZ(${a.z}deg) rotateX(${a.x}deg) rotateY(${a.y}deg)`;
  }

  setSize(px: number) {
    this.size = px;
    this.el.style.setProperty('--d', `${px}px`);
  }

  /** Centre of the dice in board pixels. `animate` slides it (turn change). */
  place(x: number, y: number, animate = false) {
    this.pos = { x, y };
    this.el.classList.toggle('sliding', animate);
    this.el.style.transform = `translate3d(${x - this.size / 2}px, ${y - this.size / 2}px, 0)`;
  }

  setFace(v: number) {
    const f = FACES.find((x) => x.v === v)!;
    this.value = v;
    this.angles = { x: f.show[0] + REST_TILT.x, y: f.show[1] + REST_TILT.y, z: -12 };
    this.applyAngles();
  }

  setEnabled(on: boolean) {
    this.el.classList.toggle('ready', on);
    this.el.classList.toggle('disabled', !on);
  }

  /**
   * Throw from `from` (a direction away from the board centre, in px) onto the current spot,
   * spinning forward on X and Y and settling with the server's value facing up.
   */
  async roll(value: number, durationMs: number, from: { x: number; y: number }) {
    this.setEnabled(false);
    const f = FACES.find((x) => x.v === value)!;
    const turnsX = 2 + Math.floor(Math.random() * 2);
    const turnsY = 1 + Math.floor(Math.random() * 2);
    const target = {
      x: Math.ceil(this.angles.x / 360) * 360 + turnsX * 360 + f.show[0] + REST_TILT.x,
      y: Math.ceil(this.angles.y / 360) * 360 + turnsY * 360 + f.show[1] + REST_TILT.y,
      z: Math.round((Math.random() - 0.5) * 36),
    };
    const lift = this.size * 0.9;
    const d = Math.max(200, durationMs);
    const throwAnim = this.mover.animate(
      [
        { transform: `translate(${from.x}px, ${from.y}px) scale(1.6)`, offset: 0 },
        { transform: `translate(${from.x * 0.45}px, ${from.y * 0.45 - lift}px) scale(1.4)`, offset: 0.32 },
        { transform: 'translate(0px, 0px) scale(1)', offset: 0.62 },
        { transform: `translate(${-from.x * 0.08}px, ${-from.y * 0.08 - lift * 0.28}px) scale(1.1)`, offset: 0.76 },
        { transform: 'translate(0px, 0px) scale(1)', offset: 0.88 },
        { transform: `translate(0px, ${-lift * 0.05}px) scale(1.02)`, offset: 0.94 },
        { transform: 'translate(0px, 0px) scale(1)', offset: 1 },
      ],
      { duration: d, easing: 'linear' },
    );
    const shadowAnim = this.shadow.animate(
      [
        { transform: `translate(${from.x}px, ${from.y + lift * 0.6}px) scale(1.5)`, opacity: 0.15, offset: 0 },
        { transform: `translate(${from.x * 0.45}px, ${from.y * 0.45 + lift * 0.5}px) scale(1.35)`, opacity: 0.2, offset: 0.32 },
        { transform: 'translate(0px, 0px) scale(1)', opacity: 0.55, offset: 0.62 },
        { transform: 'translate(0px, 0px) scale(1.12)', opacity: 0.35, offset: 0.76 },
        { transform: 'translate(0px, 0px) scale(1)', opacity: 0.55, offset: 1 },
      ],
      { duration: d, easing: 'linear' },
    );
    const spin = this.cube.animate([{ transform: this.cubeTransform(this.angles) }, { transform: this.cubeTransform(target) }], {
      duration: d * 0.9,
      easing: 'cubic-bezier(.12,.62,.22,1)',
      fill: 'forwards',
    });
    await Promise.all([throwAnim.finished, shadowAnim.finished, spin.finished]).catch(() => undefined);
    this.angles = target;
    this.applyAngles();
    spin.cancel();
    this.value = value;
    this.el.classList.add('landed');
    setTimeout(() => this.el.classList.remove('landed'), 450);
  }

  get position() {
    return this.pos;
  }
}
