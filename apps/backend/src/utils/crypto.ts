import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

/** Fair, unbiased server dice using Node's CSPRNG (rejection sampling is done by randomInt). */
export const rollDice = (): number => randomInt(1, 7);

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const uuid = () => randomUUID();
export const randomToken = (bytes = 48) => randomBytes(bytes).toString('base64url');

/** Unbiased Fisher–Yates shuffle with crypto randomness (tournament seeding, bot selection). */
export function secureShuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Stable JSON for request hashing (sorted keys). */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}

/** Random-but-readable public user code, e.g. LD48271936. */
export const userCode = () => `LD${randomInt(10_000_000, 99_999_999)}`;
