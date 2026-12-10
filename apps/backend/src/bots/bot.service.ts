import { parse } from 'csv-parse/sync';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { BOT_STYLES, type BotProfile, type BotStyle } from '@ludo/engine';
import { execute, pool, query, queryOne, withTransaction, type Db } from '../database/pool';
import { settings } from '../services/settings.service';
import { AppError, Errors } from '../utils/errors';
import { secureShuffle } from '../utils/crypto';

export type Difficulty = 'easy' | 'medium' | 'hard' | 'expert';
export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard', 'expert'];

export interface BotRow extends RowDataPacket {
  id: number;
  name: string;
  avatar_url: string | null;
  description: string | null;
  difficulty: Difficulty;
  winning_potency: number;
  playing_style: BotStyle;
  status: 'active' | 'inactive';
  metadata: unknown;
  games_played?: number;
  wins?: number;
  losses?: number;
}

export const botInput = z.object({
  name: z.string().trim().min(2).max(40).regex(/^[\p{L}\p{N} _.'-]+$/u, 'Name contains invalid characters'),
  avatarUrl: z.string().trim().url().max(500).regex(/^https?:\/\//, 'Must be an http(s) URL').nullable().optional(),
  description: z.string().trim().max(255).nullable().optional(),
  difficulty: z.enum(['easy', 'medium', 'hard', 'expert']),
  winningPotency: z.number().int().min(10).max(100),
  playingStyle: z.enum(['balanced', 'aggressive', 'defensive', 'racer']).default('balanced'),
  status: z.enum(['active', 'inactive']).default('active'),
  metadata: z.record(z.unknown()).nullable().optional(),
});
export type BotInput = z.infer<typeof botInput>;

export const CSV_HEADERS = ['bot_name', 'image_url', 'description', 'difficulty', 'winning_potency', 'status'] as const;
const OPTIONAL_HEADERS = ['playing_style'];

export function botProfile(b: Pick<BotRow, 'winning_potency' | 'playing_style'>): BotProfile {
  return { potency: b.winning_potency, style: BOT_STYLES.includes(b.playing_style) ? b.playing_style : 'balanced' };
}

function csvEscape(v: unknown) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function verifyImage(url: string): Promise<string | null> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(url, { method: 'HEAD', signal: ctrl.signal, redirect: 'follow' });
    clearTimeout(t);
    if (!res.ok) return `Image URL responded with HTTP ${res.status}`;
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) return `URL is not an image (content-type: ${type || 'unknown'})`;
    return null;
  } catch {
    return 'Image URL could not be reached';
  }
}

interface RowError {
  row: number;
  field: string;
  message: string;
}

export const bots = {
  async list(f: { search?: string; status?: string; difficulty?: string; page: number; pageSize: number }) {
    const where = ['b.deleted_at IS NULL'];
    const params: unknown[] = [];
    if (f.search) {
      where.push('b.name LIKE ?');
      params.push(`%${f.search}%`);
    }
    if (f.status) {
      where.push('b.status = ?');
      params.push(f.status);
    }
    if (f.difficulty) {
      where.push('b.difficulty = ?');
      params.push(f.difficulty);
    }
    const w = where.join(' AND ');
    const [{ total }] = await query<RowDataPacket & { total: number }>(pool, `SELECT COUNT(*) total FROM bots b WHERE ${w}`, params);
    const items = await query<BotRow>(
      pool,
      `SELECT b.*, IFNULL(s.games_played,0) games_played, IFNULL(s.wins,0) wins, IFNULL(s.losses,0) losses
       FROM bots b LEFT JOIN bot_statistics s ON s.bot_id = b.id WHERE ${w} ORDER BY b.id DESC LIMIT ? OFFSET ?`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize],
    );
    return { items, total: Number(total), page: f.page, pageSize: f.pageSize };
  },

  async get(id: number, db: Db = pool) {
    const b = await queryOne<BotRow>(
      db,
      `SELECT b.*, IFNULL(s.games_played,0) games_played, IFNULL(s.wins,0) wins, IFNULL(s.losses,0) losses
       FROM bots b LEFT JOIN bot_statistics s ON s.bot_id = b.id WHERE b.id = ? AND b.deleted_at IS NULL`,
      [id],
    );
    if (!b) throw Errors.notFound('Bot');
    return b;
  },

  async create(input: BotInput, adminId: number | null, importId: number | null = null, conn: Db = pool) {
    try {
      const r = await execute(
        conn,
        `INSERT INTO bots (name, avatar_url, description, difficulty, winning_potency, playing_style, status, metadata, import_id, created_by)
         VALUES (?,?,?,?,?,?,?,CAST(? AS JSON),?,?)`,
        [input.name, input.avatarUrl ?? null, input.description ?? null, input.difficulty, input.winningPotency, input.playingStyle, input.status, JSON.stringify(input.metadata ?? {}), importId, adminId],
      );
      await execute(conn, 'INSERT INTO bot_statistics (bot_id) VALUES (?)', [r.insertId]);
      return r.insertId;
    } catch (e) {
      if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw Errors.conflict('BOT_NAME_TAKEN', `A bot named "${input.name}" already exists`);
      throw e;
    }
  },

  async update(id: number, input: Partial<BotInput>) {
    const map: Record<string, string> = {
      name: 'name', avatarUrl: 'avatar_url', description: 'description', difficulty: 'difficulty',
      winningPotency: 'winning_potency', playingStyle: 'playing_style', status: 'status',
    };
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [k, col] of Object.entries(map)) {
      if (k in input) {
        sets.push(`${col} = ?`);
        params.push((input as Record<string, unknown>)[k] ?? null);
      }
    }
    if ('metadata' in input) {
      sets.push('metadata = CAST(? AS JSON)');
      params.push(JSON.stringify(input.metadata ?? {}));
    }
    if (!sets.length) return;
    try {
      const r = await execute(pool, `UPDATE bots SET ${sets.join(', ')} WHERE id = ? AND deleted_at IS NULL`, [...params, id]);
      if (!r.affectedRows) throw Errors.notFound('Bot');
    } catch (e) {
      if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw Errors.conflict('BOT_NAME_TAKEN', 'A bot with that name already exists');
      throw e;
    }
  },

  async remove(id: number) {
    const r = await execute(pool, "UPDATE bots SET deleted_at = UTC_TIMESTAMP(3), status = 'inactive' WHERE id = ? AND deleted_at IS NULL", [id]);
    if (!r.affectedRows) throw Errors.notFound('Bot');
  },

  /** Random active bots for seat filling. Prefers the requested difficulty, falls back to any active bot. */
  async pick(count: number, opts: { difficulty?: Difficulty | null; excludeIds?: number[] } = {}, db: Db = pool): Promise<BotRow[]> {
    if (count <= 0) return [];
    const exclude = opts.excludeIds?.length ? opts.excludeIds : [0];
    let rows: BotRow[] = [];
    if (opts.difficulty) {
      rows = await query<BotRow>(db, "SELECT * FROM bots WHERE status='active' AND deleted_at IS NULL AND difficulty = ? AND id NOT IN (?)", [opts.difficulty, exclude]);
    }
    if (rows.length < count) {
      const more = await query<BotRow>(db, "SELECT * FROM bots WHERE status='active' AND deleted_at IS NULL AND id NOT IN (?)", [[...exclude, ...rows.map((r) => r.id)]]);
      rows = [...secureShuffle(rows), ...secureShuffle(more)];
    } else rows = secureShuffle(rows);
    if (rows.length < count) throw new AppError('NO_BOTS_AVAILABLE', 'Not enough active bots are configured', 503);
    return rows.slice(0, count);
  },

  async potencyRange(difficulty: Difficulty) {
    const ranges = await settings.get('bots.difficulty_potency');
    return ranges[difficulty] ?? [36, 60];
  },

  async recordResults(conn: PoolConnection, results: { botId: number; won: boolean; captures: number }[]) {
    for (const r of results) {
      await execute(
        conn,
        `INSERT INTO bot_statistics (bot_id, games_played, wins, losses, captures, last_played_at) VALUES (?,1,?,?,?,UTC_TIMESTAMP(3))
         ON DUPLICATE KEY UPDATE games_played = games_played + 1, wins = wins + VALUES(wins), losses = losses + VALUES(losses),
           captures = captures + VALUES(captures), last_played_at = VALUES(last_played_at)`,
        [r.botId, r.won ? 1 : 0, r.won ? 0 : 1, r.captures],
      );
    }
  },

  async stats() {
    const [summary] = await query<RowDataPacket>(
      pool,
      `SELECT COUNT(*) total, SUM(status='active') active, SUM(status='inactive') inactive FROM bots WHERE deleted_at IS NULL`,
    );
    const byDifficulty = await query<RowDataPacket>(
      pool,
      `SELECT b.difficulty, COUNT(*) bots, SUM(IFNULL(s.games_played,0)) games, SUM(IFNULL(s.wins,0)) wins,
         ROUND(100 * SUM(IFNULL(s.wins,0)) / NULLIF(SUM(IFNULL(s.games_played,0)),0), 1) win_rate, ROUND(AVG(b.winning_potency)) avg_potency
       FROM bots b LEFT JOIN bot_statistics s ON s.bot_id = b.id WHERE b.deleted_at IS NULL GROUP BY b.difficulty`,
    );
    const top = await query<RowDataPacket>(
      pool,
      `SELECT b.id, b.name, b.difficulty, b.winning_potency, s.games_played, s.wins, ROUND(100*s.wins/NULLIF(s.games_played,0),1) win_rate
       FROM bots b JOIN bot_statistics s ON s.bot_id = b.id WHERE b.deleted_at IS NULL AND s.games_played > 0 ORDER BY s.games_played DESC LIMIT 10`,
    );
    return { summary, byDifficulty, top };
  },

  // ── CSV import ───────────────────────────────────────────────────────────
  async previewImport(filename: string, csvText: string, opts: { verifyImages?: boolean; adminId: number | null }) {
    let records: Record<string, string>[];
    try {
      records = parse(csvText, { columns: (h: string[]) => h.map((x) => x.trim().toLowerCase()), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
    } catch (e) {
      throw new AppError('CSV_PARSE_ERROR', `Could not parse CSV: ${(e as Error).message}`, 422);
    }
    const header = csvText.replace(/^﻿/, '').split(/\r?\n/, 1)[0].split(',').map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
    const missing = CSV_HEADERS.filter((h) => !header.includes(h));
    const unknown = header.filter((h) => !(CSV_HEADERS as readonly string[]).includes(h) && !OPTIONAL_HEADERS.includes(h));
    if (missing.length || unknown.length) {
      throw new AppError('CSV_HEADERS_INVALID', `CSV headers invalid. Missing: [${missing.join(', ')}] Unknown: [${unknown.join(', ')}]`, 422, {
        expected: CSV_HEADERS,
        optional: OPTIONAL_HEADERS,
      });
    }
    if (records.length === 0) throw new AppError('CSV_EMPTY', 'The CSV has no data rows', 422);
    if (records.length > 5000) throw new AppError('CSV_TOO_LARGE', 'Import at most 5000 bots per file', 422);

    const existing = new Set(
      (await query<RowDataPacket & { name: string }>(pool, 'SELECT name FROM bots WHERE deleted_at IS NULL')).map((r) => r.name.toLowerCase()),
    );
    const seen = new Set<string>();
    const errors: RowError[] = [];
    const valid: (BotInput & { row: number })[] = [];
    const failedRows: { row: number; record: Record<string, string>; errors: string[] }[] = [];

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const rowNo = i + 2; // header is row 1
      const rowErrors: RowError[] = [];
      const potency = Number(rec.winning_potency);
      const candidate = {
        name: rec.bot_name ?? '',
        avatarUrl: rec.image_url || null,
        description: rec.description || null,
        difficulty: (rec.difficulty ?? '').toLowerCase(),
        winningPotency: Number.isInteger(potency) ? potency : NaN,
        playingStyle: (rec.playing_style || 'balanced').toLowerCase(),
        status: (rec.status || 'active').toLowerCase(),
      };
      const parsed = botInput.safeParse(candidate);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const field = { name: 'bot_name', avatarUrl: 'image_url', winningPotency: 'winning_potency', playingStyle: 'playing_style' }[String(issue.path[0])] ?? String(issue.path[0]);
          rowErrors.push({ row: rowNo, field, message: field === 'winning_potency' ? 'winning_potency must be an integer between 10 and 100' : issue.message });
        }
      }
      if (!rec.image_url) rowErrors.push({ row: rowNo, field: 'image_url', message: 'image_url is required' });
      const key = candidate.name.trim().toLowerCase();
      if (key && seen.has(key)) rowErrors.push({ row: rowNo, field: 'bot_name', message: 'Duplicate bot name within this file' });
      else if (key && existing.has(key)) rowErrors.push({ row: rowNo, field: 'bot_name', message: 'A bot with this name already exists' });
      seen.add(key);
      if (rowErrors.length) {
        errors.push(...rowErrors);
        failedRows.push({ row: rowNo, record: rec, errors: rowErrors.map((e) => `${e.field}: ${e.message}`) });
      } else valid.push({ ...(parsed as { data: BotInput }).data, row: rowNo });
    }

    if (opts.verifyImages && valid.length) {
      const queue = [...valid];
      const bad = new Map<number, string>();
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          for (let v = queue.shift(); v; v = queue.shift()) {
            const err = await verifyImage(v.avatarUrl!);
            if (err) bad.set(v.row, err);
          }
        }),
      );
      for (const [row, message] of bad) {
        const idx = valid.findIndex((v) => v.row === row);
        const rec = records[row - 2];
        errors.push({ row, field: 'image_url', message });
        failedRows.push({ row, record: rec, errors: [`image_url: ${message}`] });
        valid.splice(idx, 1);
      }
    }

    failedRows.sort((a, b) => a.row - b.row);
    const failedCsv = failedRows.length
      ? [[...CSV_HEADERS, 'playing_style', 'row', 'errors'].join(','), ...failedRows.map((f) => [...CSV_HEADERS.map((h) => csvEscape(f.record[h])), csvEscape(f.record.playing_style), f.row, csvEscape(f.errors.join('; '))].join(','))].join('\n')
      : null;

    const r = await execute(
      pool,
      `INSERT INTO bot_imports (admin_id, filename, total_rows, failed_rows, status, errors, valid_rows, failed_csv)
       VALUES (?,?,?,?, 'previewed', CAST(? AS JSON), CAST(? AS JSON), ?)`,
      [opts.adminId, filename.slice(0, 255), records.length, failedRows.length, JSON.stringify(errors), JSON.stringify(valid), failedCsv],
    );
    return { importId: r.insertId, totalRows: records.length, validCount: valid.length, failedCount: failedRows.length, preview: valid.slice(0, 200), errors: errors.slice(0, 500) };
  },

  async commitImport(importId: number, adminId: number | null) {
    return withTransaction(async (conn) => {
      const imp = await queryOne<RowDataPacket & { status: string; valid_rows: unknown; failed_csv: string | null; failed_rows: number; errors: unknown }>(
        conn,
        'SELECT * FROM bot_imports WHERE id = ? FOR UPDATE',
        [importId],
      );
      if (!imp) throw Errors.notFound('Import');
      if (imp.status !== 'previewed') throw Errors.conflict('IMPORT_ALREADY_COMMITTED', 'This import has already been processed');
      const rows = (typeof imp.valid_rows === 'string' ? JSON.parse(imp.valid_rows) : imp.valid_rows) as (BotInput & { row: number })[];
      const lateErrors: RowError[] = [];
      let imported = 0;
      for (const row of rows) {
        try {
          await conn.query('SAVEPOINT bot_row');
          await bots.create(row, adminId, importId, conn);
          imported++;
        } catch (e) {
          await conn.query('ROLLBACK TO SAVEPOINT bot_row');
          lateErrors.push({ row: row.row, field: 'bot_name', message: (e as Error).message });
        }
      }
      const priorErrors = (typeof imp.errors === 'string' ? JSON.parse(imp.errors) : imp.errors) as RowError[];
      let failedCsv = imp.failed_csv;
      if (lateErrors.length) {
        const extra = lateErrors.map((e) => {
          const r = rows.find((x) => x.row === e.row)!;
          return [r.name, r.avatarUrl, r.description, r.difficulty, r.winningPotency, r.status, r.playingStyle, r.row, e.message].map(csvEscape).join(',');
        });
        failedCsv = [failedCsv ?? [...CSV_HEADERS, 'playing_style', 'row', 'errors'].join(','), ...extra].join('\n');
      }
      await execute(
        conn,
        `UPDATE bot_imports SET status = 'completed', imported_rows = ?, failed_rows = failed_rows + ?, errors = CAST(? AS JSON), failed_csv = ?, completed_at = UTC_TIMESTAMP(3) WHERE id = ?`,
        [imported, lateErrors.length, JSON.stringify([...priorErrors, ...lateErrors]), failedCsv, importId],
      );
      return { importId, imported, failed: Number(imp.failed_rows) + lateErrors.length };
    });
  },

  async imports(page = 1, pageSize = 20) {
    return query(
      pool,
      `SELECT i.id, i.filename, i.total_rows, i.imported_rows, i.failed_rows, i.status, i.created_at, i.completed_at, a.name admin_name
       FROM bot_imports i LEFT JOIN admin_users a ON a.id = i.admin_id ORDER BY i.id DESC LIMIT ? OFFSET ?`,
      [pageSize, (page - 1) * pageSize],
    );
  },

  async failedCsv(importId: number) {
    const r = await queryOne<RowDataPacket & { failed_csv: string | null; filename: string }>(pool, 'SELECT failed_csv, filename FROM bot_imports WHERE id = ?', [importId]);
    if (!r) throw Errors.notFound('Import');
    return { csv: r.failed_csv ?? `${[...CSV_HEADERS, 'playing_style', 'row', 'errors'].join(',')}\n`, filename: `failed-${r.filename.replace(/\.csv$/i, '')}.csv` };
  },
};

export function sampleCsv() {
  return [
    CSV_HEADERS.join(','),
    'Lucky Lion,https://example.com/lucky.png,Strategic player,medium,65,active',
    'Dice Duchess,https://example.com/duchess.png,Plays it safe,hard,80,active',
  ].join('\n');
}
