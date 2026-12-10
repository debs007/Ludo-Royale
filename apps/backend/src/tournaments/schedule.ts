/**
 * Assigns start times to tournament matches round by round.
 *
 * - Every match of a round starts at the round's start time, unless the calendar day's capacity
 *   (`maxPerDay` playable matches) is used up; overflow matches move to the next day ("waves") at the
 *   tournament's time of day.
 * - A round starts `intervalMin` minutes after the previous round's last wave, so a match is never
 *   scheduled before the matches that feed it.
 * Byes are not playable and don't consume capacity.
 */
export interface ScheduleInput {
  round: number;
  playable: boolean;
}

export function scheduleMatches(matches: ScheduleInput[], startsAt: Date, intervalMin: number, maxPerDay: number): Date[] {
  if (maxPerDay < 1) throw new Error('maxPerDay must be ≥ 1');
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const nextDaySameTime = (d: Date) => {
    const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, startsAt.getUTCHours(), startsAt.getUTCMinutes()));
    return n;
  };
  const usage = new Map<string, number>();
  const times: Date[] = new Array(matches.length);
  const rounds = [...new Set(matches.map((m) => m.round))].sort((a, b) => a - b);
  let cursor = new Date(startsAt);
  for (const r of rounds) {
    let wave = new Date(cursor);
    let last = wave;
    matches.forEach((m, i) => {
      if (m.round !== r) return;
      if (!m.playable) {
        times[i] = wave;
        return;
      }
      while ((usage.get(dayKey(wave)) ?? 0) >= maxPerDay) wave = nextDaySameTime(wave);
      usage.set(dayKey(wave), (usage.get(dayKey(wave)) ?? 0) + 1);
      times[i] = wave;
      if (wave > last) last = wave;
    });
    cursor = new Date(last.getTime() + intervalMin * 60_000);
  }
  return times;
}
