import { DEFAULT_RULES, normalizeRules, type RulesConfig } from '@ludo/engine';
import { z } from 'zod';
import { execute, pool, query } from '../database/pool';
import { keys, redis } from '../redis/client';
import { AppError } from '../utils/errors';

/** Every admin-configurable setting, with its schema and default. */
export const SETTINGS = {
  'game.rules': { schema: z.custom<RulesConfig>((v) => { try { normalizeRules(v as RulesConfig); return true; } catch { return false; } }), default: DEFAULT_RULES, description: 'Ludo rule variations' },
  'game.turn_timeout_seconds': { schema: z.number().int().min(5).max(120), default: 15, description: 'Seconds a player has to act on their turn' },
  'game.max_missed_turns': { schema: z.number().int().min(1).max(10), default: 3, description: 'Missed turns (in total, per match) before a player is out. A missed turn is never played for them.' },
  'game.match_start_delay_seconds': { schema: z.number().int().min(2).max(60), default: 6, description: 'Countdown before the first turn' },
  'game.bot_move_delay_ms': { schema: z.tuple([z.number().int().min(200), z.number().int().max(5000)]), default: [700, 1400], description: 'Bot thinking delay range (ms)' },
  'game.snapshot_every_versions': { schema: z.number().int().min(1).max(100), default: 10, description: 'Durable match snapshot interval (state versions)' },
  'game.animation': {
    schema: z.object({ diceRollMs: z.number().int().min(300).max(3000), tokenStepMs: z.number().int().min(60).max(600), confetti: z.boolean(), reducedEffectsOnLowEnd: z.boolean() }),
    default: { diceRollMs: 900, tokenStepMs: 150, confetti: true, reducedEffectsOnLowEnd: true },
    description: 'Client animation configuration',
  },
  'platform.maintenance_mode': { schema: z.boolean(), default: false, description: 'Blocks new matches and logins for non-admins' },
  'platform.maintenance_message': { schema: z.string().max(300), default: 'We are upgrading the game. Back soon!', description: 'Shown during maintenance' },
  'wallet.signup_bonus': { schema: z.number().int().min(0).max(1_000_000), default: 500, description: 'Sign-up bonus: coins every new player gets on their first Google sign-in (0 = none)' },
  'wallet.daily_rewards': { schema: z.array(z.number().int().min(0)).min(1).max(31), default: [20, 30, 40, 50, 75, 100, 150], description: 'Daily reward by streak day (last value repeats)' },
  'bots.difficulty_potency': {
    schema: z.record(z.enum(['easy', 'medium', 'hard', 'expert']), z.tuple([z.number().int().min(10), z.number().int().max(100)])),
    default: { easy: [10, 35], medium: [36, 60], hard: [61, 85], expert: [86, 100] },
    description: 'Winning-potency range per difficulty',
  },
  'recharge.enabled': { schema: z.boolean(), default: false, description: 'Show the coin recharge screen to players' },
  'recharge.upi_id': { schema: z.string().trim().max(100).regex(/^$|^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a UPI ID like name@bank'), default: '', description: 'UPI ID players pay to (e.g. name@okhdfcbank)' },
  'recharge.payee_name': { schema: z.string().trim().max(60), default: '', description: 'Name shown in the player\'s UPI app' },
  'recharge.instructions': { schema: z.string().trim().max(500), default: 'Pay the exact amount, then enter the 12-digit UTR / transaction ID from your UPI app. Points are added once we verify the payment.', description: 'Shown on the payment screen' },
  'recharge.max_pending_per_user': { schema: z.number().int().min(1).max(20), default: 3, description: 'Unreviewed recharge requests a player may have at once' },
  'security.max_invalid_actions_per_minute': { schema: z.number().int().min(3).max(500), default: 30, description: 'Invalid game actions per minute before flagging' },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]['default'] extends infer D ? (D extends readonly unknown[] ? D : D) : never;

let local: { at: number; values: Record<string, unknown> } | null = null;
const LOCAL_TTL_MS = 5000;

async function loadAll(): Promise<Record<string, unknown>> {
  if (local && Date.now() - local.at < LOCAL_TTL_MS) return local.values;
  let values: Record<string, unknown> | null = null;
  const cached = await redis.get(keys.settings());
  if (cached) values = JSON.parse(cached);
  if (!values) {
    const rows = await query<{ setting_key: string; value: unknown }>(pool, 'SELECT setting_key, value FROM game_settings');
    values = {};
    for (const [k, def] of Object.entries(SETTINGS)) values[k] = def.default;
    // mysql2 already decodes JSON columns, so a string here is a string setting (e.g. a UPI ID), not JSON text.
    for (const r of rows) if (r.setting_key in SETTINGS) values[r.setting_key] = r.value;
    await redis.set(keys.settings(), JSON.stringify(values), 'EX', 300);
  }
  local = { at: Date.now(), values };
  return values;
}

export const settings = {
  async get<K extends SettingKey>(key: K): Promise<(typeof SETTINGS)[K]['default']> {
    const all = await loadAll();
    return (all[key] ?? SETTINGS[key].default) as (typeof SETTINGS)[K]['default'];
  },
  async all() {
    const values = await loadAll();
    return Object.entries(SETTINGS).map(([key, def]) => ({ key, value: values[key], default: def.default, description: def.description }));
  },
  async set(key: string, value: unknown, adminId: number | null) {
    const def = SETTINGS[key as SettingKey];
    if (!def) throw new AppError('UNKNOWN_SETTING', `Unknown setting ${key}`, 404);
    const parsed = (def.schema as z.ZodTypeAny).safeParse(value);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', `Invalid value for ${key}`, 422, parsed.error.flatten());
    const v = key === 'game.rules' ? normalizeRules(parsed.data) : parsed.data;
    await execute(
      pool,
      `INSERT INTO game_settings (setting_key, value, description, updated_by) VALUES (?, CAST(? AS JSON), ?, ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)`,
      [key, JSON.stringify(v), def.description, adminId],
    );
    await this.invalidate();
    return v;
  },
  async invalidate() {
    local = null;
    await redis.del(keys.settings());
  },
  async rules(override?: Partial<RulesConfig> | null): Promise<RulesConfig> {
    const base = await this.get('game.rules');
    return normalizeRules({ ...base, ...(override ?? {}) });
  },
};
