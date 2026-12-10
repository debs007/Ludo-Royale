import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { env } from '../config/env';

/**
 * Minimal, transparent migration runner: applies src/migrations/*.sql in order and records them
 * in schema_migrations. Usage: npm run migrate [-- --status]
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [path.resolve(here, '../migrations'), path.resolve(here, '../src/migrations')];

async function findDir() {
  for (const dir of candidates) {
    try {
      await readdir(dir);
      return dir;
    } catch {
      /* try next */
    }
  }
  throw new Error('migrations directory not found');
}

export async function runMigrations(opts: { database?: string; log?: boolean } = {}) {
  const conn = await mysql.createConnection({
    ...(env.DB_SOCKET ? { socketPath: env.DB_SOCKET } : { host: env.DB_HOST, port: env.DB_PORT }),
    ...(env.DB_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: opts.database ?? env.DB_NAME,
    multipleStatements: true,
  });
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(191) PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB`);
    const [rows] = await conn.query('SELECT name FROM schema_migrations');
    const applied = new Set((rows as { name: string }[]).map((r) => r.name));
    const dir = await findDir();
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    const pending = files.filter((f) => !applied.has(f));
    if (process.argv.includes('--status')) {
      console.log({ applied: [...applied], pending });
      return pending;
    }
    for (const file of pending) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      if (opts.log !== false) console.log(`→ applying ${file}`);
      // MySQL DDL auto-commits; each file is written so a failed file can be fixed and re-run.
      await conn.query(sql);
      await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
    }
    if (opts.log !== false) console.log(pending.length ? `✓ ${pending.length} migration(s) applied` : '✓ schema up to date');
    return pending;
  } finally {
    await conn.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
