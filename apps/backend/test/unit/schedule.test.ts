import { describe, expect, it } from 'vitest';
import { generateBracket } from '@ludo/engine';
import { scheduleMatches } from '../../src/tournaments/schedule';

describe('tournament scheduling', () => {
  const start = new Date('2027-01-10T18:00:00Z');

  it('schedules each round after the previous one plus the interval', () => {
    const plan = generateBracket(Array.from({ length: 8 }, (_, i) => `p${i}`));
    const times = scheduleMatches(plan.matches.map((m) => ({ round: m.round, playable: !m.isBye })), start, 15, 500);
    const byRound = (r: number) => plan.matches.map((m, i) => (m.round === r ? times[i].getTime() : null)).filter((x): x is number => x !== null);
    expect(new Set(byRound(1))).toEqual(new Set([start.getTime()]));
    expect(Math.min(...byRound(2))).toBe(start.getTime() + 15 * 60_000);
    expect(Math.min(...byRound(3))).toBe(start.getTime() + 30 * 60_000);
  });

  it('respects the per-day match cap by moving overflow to the next day (1000 players, cap 300)', () => {
    const plan = generateBracket(Array.from({ length: 1000 }, (_, i) => `p${i}`), { thirdPlace: true });
    const times = scheduleMatches(plan.matches.map((m) => ({ round: m.round, playable: !m.isBye })), start, 10, 300);
    const perDay = new Map<string, number>();
    plan.matches.forEach((m, i) => {
      if (m.isBye) return;
      const d = times[i].toISOString().slice(0, 10);
      perDay.set(d, (perDay.get(d) ?? 0) + 1);
    });
    for (const n of perDay.values()) expect(n).toBeLessThanOrEqual(300);
    expect([...perDay.values()].reduce((a, b) => a + b, 0)).toBe(1000); // 999 knockout + 1 third-place
    // bracket order is never violated: every match starts after both of its feeders
    const idx = new Map(plan.matches.map((m, i) => [m.key, i]));
    for (const m of plan.matches) {
      if (!m.nextKey) continue;
      expect(times[idx.get(m.nextKey)!].getTime()).toBeGreaterThan(times[idx.get(m.key)!].getTime());
    }
  });

  it('supports the maximum of 500 matches in one day', () => {
    const plan = generateBracket(Array.from({ length: 1000 }, (_, i) => `p${i}`));
    const times = scheduleMatches(plan.matches.map((m) => ({ round: m.round, playable: !m.isBye })), start, 5, 500);
    const first = plan.matches.filter((m, i) => !m.isBye && times[i].toISOString().slice(0, 10) === '2027-01-10').length;
    expect(first).toBe(500);
  });
});
