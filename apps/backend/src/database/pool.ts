import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { env } from '../config/env';
import { logger } from '../config/logger';

export const connectionOptions = {
  ...(env.DB_SOCKET ? { socketPath: env.DB_SOCKET } : { host: env.DB_HOST, port: env.DB_PORT }),
  ...(env.DB_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
};

export const pool: Pool = mysql.createPool({
  ...connectionOptions,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  connectionLimit: env.DB_POOL_SIZE,
  waitForConnections: true,
  queueLimit: 0,
  timezone: 'Z',
  dateStrings: false,
  supportBigNumbers: true,
  bigNumberStrings: false,
  decimalNumbers: true,
  enableKeepAlive: true,
  namedPlaceholders: false,
});

pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

/** Anything that can run a query: the pool or a transaction connection. */
export type Db = Pool | PoolConnection;

export async function query<T = RowDataPacket>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await db.query(sql, params);
  return rows as T[];
}

export async function queryOne<T = RowDataPacket>(db: Db, sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(db, sql, params);
  return rows[0] ?? null;
}

export async function execute(db: Db, sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
  const [res] = await db.query(sql, params);
  return res as ResultSetHeader;
}

const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

/**
 * Run `fn` in a REPEATABLE READ transaction. Deadlocks / lock timeouts are retried with backoff,
 * so callers must keep transactions side-effect free outside the DB (emit events after commit).
 */
export async function withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback().catch(() => undefined);
      const code = (err as { code?: string }).code;
      if (code && RETRYABLE.has(code) && attempt < retries) {
        logger.warn({ code, attempt }, 'retrying transaction');
        await new Promise((r) => setTimeout(r, 20 * 2 ** attempt + Math.random() * 20));
        continue;
      }
      throw err;
    } finally {
      conn.release();
    }
  }
}

export async function closePool() {
  await pool.end();
}
