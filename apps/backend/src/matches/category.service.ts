import { toPublicMode } from '@ludo/engine';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { execute, pool, query, queryOne, type Db } from '../database/pool';
import { keys, redis } from '../redis/client';
import { AppError, Errors } from '../utils/errors';

export interface CategoryRow extends RowDataPacket {
  id: number;
  mode: 'classic' | 'bot';
  name: string;
  entry_fee: number;
  player_count: 2 | 4;
  winner_reward: number;
  runner_up_reward: number;
  commission_percent: number;
  max_duration_seconds: number;
  turn_timeout_seconds: number | null;
  bot_fill_enabled: number;
  matchmaking_timeout_seconds: number;
  min_human_players: number;
  bot_difficulty: 'easy' | 'medium' | 'hard' | 'expert' | null;
  rules_override: unknown;
  status: 'active' | 'inactive';
  sort_order: number;
}

export const categoryInput = z
  .object({
    mode: z.enum(['classic', 'bot']).default('classic'),
    name: z.string().trim().min(2).max(60),
    entryFee: z.number().int().min(0).max(10_000_000),
    playerCount: z.union([z.literal(2), z.literal(4)]),
    winnerReward: z.number().int().min(0).max(100_000_000).optional(),
    runnerUpReward: z.number().int().min(0).max(100_000_000).default(0),
    commissionPercent: z.number().min(0).max(100).default(10),
    maxDurationSeconds: z.number().int().min(120).max(7200).default(1800),
    turnTimeoutSeconds: z.number().int().min(5).max(120).nullable().optional(),
    botFillEnabled: z.boolean().default(true),
    matchmakingTimeoutSeconds: z.number().int().min(5).max(600).default(30),
    minHumanPlayers: z.number().int().min(1).max(4).default(1),
    botDifficulty: z.enum(['easy', 'medium', 'hard', 'expert']).nullable().optional(),
    rulesOverride: z.record(z.unknown()).nullable().optional(),
    status: z.enum(['active', 'inactive']).default('active'),
    sortOrder: z.number().int().default(0),
  })
  // Practice tables (mode 'bot') are always free and never pay out.
  .transform((c) => (c.mode === 'bot' ? { ...c, entryFee: 0, winnerReward: 0, runnerUpReward: 0, commissionPercent: 0 } : c))
  .superRefine((c, ctx) => {
    if (c.minHumanPlayers > c.playerCount) ctx.addIssue({ code: 'custom', path: ['minHumanPlayers'], message: 'Cannot exceed player count' });
    if (c.mode === 'bot' && !c.botDifficulty) ctx.addIssue({ code: 'custom', path: ['botDifficulty'], message: 'Practice tables need a difficulty' });
    if (c.playerCount === 2 && c.runnerUpReward > 0) ctx.addIssue({ code: 'custom', path: ['runnerUpReward'], message: 'Runner-up reward only applies to 4-player matches' });
  });
export type CategoryInput = z.infer<typeof categoryInput>;

/** Default winner reward: whole pool minus commission. */
export function computedWinnerReward(entryFee: number, players: number, commissionPercent: number, runnerUp = 0) {
  return Math.max(0, Math.floor(entryFee * players * (1 - commissionPercent / 100)) - runnerUp);
}

/** A table as players see it. Practice tables are free; nothing reveals how empty seats are filled. */
export function publicCategory(c: CategoryRow) {
  const practice = c.mode === 'bot';
  return {
    id: c.id,
    mode: toPublicMode(c.mode),
    name: c.name,
    entryFee: practice ? 0 : Number(c.entry_fee),
    playerCount: c.player_count,
    winnerReward: practice ? 0 : Number(c.winner_reward),
    runnerUpReward: practice ? 0 : Number(c.runner_up_reward),
    prizePool: practice ? 0 : Number(c.winner_reward) + Number(c.runner_up_reward),
    maxDurationSeconds: c.max_duration_seconds,
    matchmakingTimeoutSeconds: c.matchmaking_timeout_seconds,
    difficulty: practice ? c.bot_difficulty : null,
  };
}

async function invalidate() {
  await redis.del(keys.categories('classic'), keys.categories('bot'), keys.categories('all'));
}

export const categories = {
  async listActive(mode: 'classic' | 'bot') {
    const cached = await redis.get(keys.categories(mode));
    if (cached) return JSON.parse(cached) as ReturnType<typeof publicCategory>[];
    const rows = await query<CategoryRow>(
      pool,
      "SELECT * FROM match_categories WHERE mode = ? AND status = 'active' AND deleted_at IS NULL ORDER BY sort_order, entry_fee, player_count",
      [mode],
    );
    const out = rows.map(publicCategory);
    await redis.set(keys.categories(mode), JSON.stringify(out), 'EX', 60);
    return out;
  },

  async get(id: number, db: Db = pool) {
    const c = await queryOne<CategoryRow>(db, 'SELECT * FROM match_categories WHERE id = ? AND deleted_at IS NULL', [id]);
    if (!c) throw Errors.notFound('Match category');
    return c;
  },

  async getActive(id: number, mode: 'classic' | 'bot') {
    const c = await this.get(id);
    if (c.status !== 'active' || c.mode !== mode) throw new AppError('CATEGORY_UNAVAILABLE', 'This match type is not available right now', 409);
    return c;
  },

  async listAll() {
    return query<CategoryRow>(pool, 'SELECT * FROM match_categories WHERE deleted_at IS NULL ORDER BY mode, sort_order, entry_fee');
  },

  async create(input: CategoryInput) {
    const winner = input.winnerReward ?? computedWinnerReward(input.entryFee, input.playerCount, input.commissionPercent, input.runnerUpReward);
    const r = await execute(
      pool,
      `INSERT INTO match_categories (mode, name, entry_fee, player_count, winner_reward, runner_up_reward, commission_percent, max_duration_seconds,
        turn_timeout_seconds, bot_fill_enabled, matchmaking_timeout_seconds, min_human_players, bot_difficulty, rules_override, status, sort_order)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,CAST(? AS JSON),?,?)`,
      [
        input.mode, input.name, input.entryFee, input.playerCount, winner, input.runnerUpReward, input.commissionPercent, input.maxDurationSeconds,
        input.turnTimeoutSeconds ?? null, input.botFillEnabled ? 1 : 0, input.matchmakingTimeoutSeconds, input.minHumanPlayers,
        input.botDifficulty ?? null, input.rulesOverride ? JSON.stringify(input.rulesOverride) : null, input.status, input.sortOrder,
      ],
    );
    await invalidate();
    return r.insertId;
  },

  async update(id: number, input: CategoryInput) {
    const winner = input.winnerReward ?? computedWinnerReward(input.entryFee, input.playerCount, input.commissionPercent, input.runnerUpReward);
    const r = await execute(
      pool,
      `UPDATE match_categories SET mode=?, name=?, entry_fee=?, player_count=?, winner_reward=?, runner_up_reward=?, commission_percent=?,
        max_duration_seconds=?, turn_timeout_seconds=?, bot_fill_enabled=?, matchmaking_timeout_seconds=?, min_human_players=?, bot_difficulty=?,
        rules_override=CAST(? AS JSON), status=?, sort_order=? WHERE id = ? AND deleted_at IS NULL`,
      [
        input.mode, input.name, input.entryFee, input.playerCount, winner, input.runnerUpReward, input.commissionPercent, input.maxDurationSeconds,
        input.turnTimeoutSeconds ?? null, input.botFillEnabled ? 1 : 0, input.matchmakingTimeoutSeconds, input.minHumanPlayers,
        input.botDifficulty ?? null, input.rulesOverride ? JSON.stringify(input.rulesOverride) : null, input.status, input.sortOrder, id,
      ],
    );
    if (!r.affectedRows) throw Errors.notFound('Match category');
    await invalidate();
  },

  async setStatus(id: number, status: 'active' | 'inactive') {
    await execute(pool, 'UPDATE match_categories SET status = ? WHERE id = ? AND deleted_at IS NULL', [status, id]);
    await invalidate();
  },

  async remove(id: number) {
    await execute(pool, "UPDATE match_categories SET deleted_at = UTC_TIMESTAMP(3), status = 'inactive' WHERE id = ?", [id]);
    await invalidate();
  },
};
