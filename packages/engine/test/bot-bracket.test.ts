import { describe, expect, it } from 'vitest';
import {
  BASE,
  TRACK_CELLS,
  applyRoll,
  chooseBotMove,
  createGame,
  generateBracket,
  playableMatchCount,
  seedOrder,
  simulateGame,
  tokenGridPosition,
} from '../src';

/** Deterministic PRNG (mulberry32) so statistical tests are reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('bot strategy', () => {
  it('a 100-potency bot takes an available capture', () => {
    const g = createGame(['red', 'yellow']);
    g.players[0].tokens = [10, 30, BASE, BASE];
    g.players[1].tokens = [38, BASE, BASE, BASE]; // yellow at abs 12
    const s = applyRoll(g, 0, 2).state;
    const m = chooseBotMove(s, 0, { potency: 100, style: 'balanced' }, rng(1));
    expect(m?.tokenIndex).toBe(0);
    expect(m?.captures).toHaveLength(1);
  });

  it('completes full bot-vs-bot games with fair dice for 2 and 4 players', () => {
    const dice = rng(42);
    for (const n of [2, 4]) {
      const profiles = Array.from({ length: n }, () => ({ potency: 60, style: 'balanced' as const }));
      const r = simulateGame(profiles, () => 1 + Math.floor(dice() * 6), {}, rng(7));
      expect(r.state.phase).toBe('finished');
      expect(r.state.rankings).toHaveLength(n);
    }
  });

  it('higher potency wins more often with identical fair dice (no dice manipulation)', () => {
    const dice = rng(2026);
    const botRng = rng(99);
    let strongWins = 0;
    const games = 300;
    for (let i = 0; i < games; i++) {
      // alternate seats so first-move advantage cancels out
      const strongSeat = i % 2;
      const profiles = [
        { potency: strongSeat === 0 ? 100 : 10, style: 'balanced' as const },
        { potency: strongSeat === 1 ? 100 : 10, style: 'balanced' as const },
      ];
      const r = simulateGame(profiles, () => 1 + Math.floor(dice() * 6), {}, botRng);
      if (r.state.winnerSeat === strongSeat) strongWins++;
    }
    expect(strongWins / games).toBeGreaterThan(0.55);
  });
});

describe('knockout bracket', () => {
  it('produces standard seed order', () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  it('handles a power-of-two field without byes', () => {
    const b = generateBracket(['a', 'b', 'c', 'd']);
    expect(b.byes).toBe(0);
    expect(b.rounds).toBe(2);
    expect(b.matches.filter((m) => m.round === 1).every((m) => m.slotA && m.slotB)).toBe(true);
  });

  it('distributes byes so no match is bye-vs-bye (1000 participants)', () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `p${i + 1}`);
    const b = generateBracket(ids, { thirdPlace: true });
    expect(b.size).toBe(1024);
    expect(b.rounds).toBe(10);
    expect(b.byes).toBe(24);
    const r1 = b.matches.filter((m) => m.round === 1);
    expect(r1).toHaveLength(512);
    expect(r1.filter((m) => m.isBye)).toHaveLength(24);
    expect(r1.some((m) => !m.slotA && !m.slotB)).toBe(false);
    const placed = r1.flatMap((m) => [m.slotA, m.slotB]).filter(Boolean);
    expect(new Set(placed).size).toBe(1000);
    expect(b.matches.find((m) => m.isThirdPlace)).toBeTruthy();
    expect(playableMatchCount(1000, true)).toBe(1000);
  });

  it('wires winners to the correct next match and slot', () => {
    const b = generateBracket(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    const m = b.matches.find((x) => x.key === 'R1-M3')!;
    expect(m.nextKey).toBe('R2-M2');
    expect(m.nextSlot).toBe('A');
    expect(b.matches.find((x) => x.key === 'R1-M4')!.nextSlot).toBe('B');
    expect(b.matches.find((x) => x.key === 'R3-M1')!.nextKey).toBeNull();
  });
});

describe('layout', () => {
  it('maps every track cell uniquely and puts starts at the right spots', () => {
    const keys = new Set(TRACK_CELLS.map((c) => `${c.x},${c.y}`));
    expect(keys.size).toBe(52);
    expect(tokenGridPosition('red', 0, 0)).toEqual({ x: 1.5, y: 6.5 });
    expect(tokenGridPosition('green', 0, 0)).toEqual({ x: 8.5, y: 1.5 });
    expect(tokenGridPosition('yellow', 0, 0)).toEqual({ x: 13.5, y: 8.5 });
    expect(tokenGridPosition('blue', 0, 0)).toEqual({ x: 6.5, y: 13.5 });
    // last track cell before home column is the middle of the colour's own arm
    expect(tokenGridPosition('red', 50, 0)).toEqual({ x: 0.5, y: 7.5 });
    expect(tokenGridPosition('red', 51, 0)).toEqual({ x: 1.5, y: 7.5 });
  });
});
