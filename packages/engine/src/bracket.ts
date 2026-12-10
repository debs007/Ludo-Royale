/**
 * Single-elimination knockout bracket generation.
 *
 * - Bracket size is the next power of two ≥ participant count.
 * - Byes go to the top seeds using standard seed ordering (1 v N, 2 v N-1 …), so a bye is never
 *   paired with another bye and byes are spread evenly through the bracket.
 * - Optional third-place match fed by the two semi-final losers.
 */
export interface BracketMatchPlan {
  key: string; // e.g. "R1-M3"
  round: number; // 1-based
  position: number; // 1-based within round
  slotA: string | null; // participant id, or null = TBD / bye
  slotB: string | null;
  isBye: boolean; // round-1 match where one slot is empty
  nextKey: string | null; // where the winner goes
  nextSlot: 'A' | 'B' | null;
  loserNextKey: string | null; // third-place feed
  loserNextSlot: 'A' | 'B' | null;
  isThirdPlace: boolean;
}

export interface BracketPlan {
  size: number;
  rounds: number;
  byes: number;
  matches: BracketMatchPlan[];
}

export function nextPowerOfTwo(n: number): number {
  let s = 1;
  while (s < n) s *= 2;
  return Math.max(2, s);
}

/** Standard seed order for a bracket of `size` (e.g. 8 → [1,8,4,5,2,7,3,6]). */
export function seedOrder(size: number): number[] {
  let order = [1, 2];
  while (order.length < size) {
    const len = order.length * 2 + 1;
    order = order.flatMap((s) => [s, len - s]);
  }
  return order;
}

export function roundName(round: number, totalRounds: number): string {
  const fromEnd = totalRounds - round;
  if (fromEnd === 0) return 'Final';
  if (fromEnd === 1) return 'Semi-final';
  if (fromEnd === 2) return 'Quarter-final';
  return `Round of ${2 ** (fromEnd + 1)}`;
}

/**
 * @param seededIds participant ids in seed order (index 0 = seed 1). Shuffle before calling for random seeding.
 */
export function generateBracket(seededIds: string[], opts: { thirdPlace?: boolean } = {}): BracketPlan {
  const n = seededIds.length;
  if (n < 2) throw new Error('A knockout bracket needs at least 2 participants');
  if (new Set(seededIds).size !== n) throw new Error('Duplicate participant ids');
  const size = nextPowerOfTwo(n);
  const rounds = Math.log2(size);
  const order = seedOrder(size);
  const matches: BracketMatchPlan[] = [];
  const key = (r: number, p: number) => `R${r}-M${p}`;

  for (let r = 1; r <= rounds; r++) {
    const count = size / 2 ** r;
    for (let p = 1; p <= count; p++) {
      let slotA: string | null = null;
      let slotB: string | null = null;
      if (r === 1) {
        const seedA = order[(p - 1) * 2];
        const seedB = order[(p - 1) * 2 + 1];
        slotA = seedA <= n ? seededIds[seedA - 1] : null;
        slotB = seedB <= n ? seededIds[seedB - 1] : null;
      }
      matches.push({
        key: key(r, p),
        round: r,
        position: p,
        slotA,
        slotB,
        isBye: r === 1 && (slotA === null) !== (slotB === null),
        nextKey: r < rounds ? key(r + 1, Math.ceil(p / 2)) : null,
        nextSlot: r < rounds ? (p % 2 === 1 ? 'A' : 'B') : null,
        loserNextKey: null,
        loserNextSlot: null,
        isThirdPlace: false,
      });
    }
  }

  if (opts.thirdPlace && rounds >= 2) {
    const tp: BracketMatchPlan = {
      key: `R${rounds}-TP`,
      round: rounds,
      position: 2,
      slotA: null,
      slotB: null,
      isBye: false,
      nextKey: null,
      nextSlot: null,
      loserNextKey: null,
      loserNextSlot: null,
      isThirdPlace: true,
    };
    const semis = matches.filter((m) => m.round === rounds - 1);
    semis[0].loserNextKey = tp.key;
    semis[0].loserNextSlot = 'A';
    semis[1].loserNextKey = tp.key;
    semis[1].loserNextSlot = 'B';
    matches.push(tp);
  }
  return { size, rounds, byes: size - n, matches };
}

/** Total playable (non-bye) matches for `n` participants. */
export function playableMatchCount(n: number, thirdPlace = false): number {
  return n - 1 + (thirdPlace && n >= 4 ? 1 : 0);
}
