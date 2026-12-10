import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { env } from '../config/env';
import { logger } from '../config/logger';

function create(name: string, opts: { forBull?: boolean } = {}) {
  const r = new Redis(env.REDIS_URL, {
    keyPrefix: opts.forBull ? undefined : env.REDIS_PREFIX,
    maxRetriesPerRequest: opts.forBull ? null : 3,
    enableReadyCheck: true,
    connectionName: `${env.APP_NAME}:${name}`,
  });
  r.on('error', (err) => logger.error({ err, name }, 'redis error'));
  return r;
}

/** General-purpose client (prefixed keys). */
export const redis = create('main');

/** BullMQ requires its own connections without keyPrefix and with maxRetriesPerRequest=null. */
export function createBullConnection(name: string) {
  return create(`bull:${name}`, { forBull: true });
}

/** Raw (unprefixed) connections for socket.io adapter / emitter pub-sub. */
export function createRawClient(name: string) {
  return create(`raw:${name}`, { forBull: true });
}

export const keys = {
  matchState: (id: string) => `match:${id}:state`,
  matchActions: (id: string) => `match:${id}:actions`,
  matchLock: (id: string) => `lock:match:${id}`,
  userActiveMatch: (userId: number) => `user:${userId}:match`,
  userTicket: (userId: number) => `user:${userId}:ticket`,
  userPlayLock: (userId: number) => `lock:play:${userId}`,
  mmQueue: (categoryId: number) => `mm:queue:${categoryId}`,
  mmLock: (categoryId: number) => `lock:mm:${categoryId}`,
  presence: (userId: number) => `presence:${userId}`,
  online: () => 'presence:online',
  settings: () => 'cache:settings',
  categories: (mode: string) => `cache:categories:${mode}`,
  tournamentsList: () => 'cache:tournaments:list',
  lbWeekly: (week: string) => `lb:weekly:${week}`,
  lbAll: () => 'lb:alltime',
  rate: (scope: string, id: string) => `rate:${scope}:${id}`,
  adminSession: (sid: string) => `admin:session:${sid}`,
  invalidActions: (userId: number) => `sec:invalid:${userId}`,
};

const RELEASE_LOCK = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/**
 * Distributed lock (single Redis instance, token-checked release). Suitable for serialising
 * per-match and per-queue mutations across socket and worker processes.
 */
export async function withLock<T>(key: string, fn: () => Promise<T>, opts: { ttlMs?: number; waitMs?: number } = {}): Promise<T> {
  const ttl = opts.ttlMs ?? 5000;
  const deadline = Date.now() + (opts.waitMs ?? 3000);
  const token = randomUUID();
  let delay = 10;
  for (;;) {
    const ok = await redis.set(key, token, 'PX', ttl, 'NX');
    if (ok === 'OK') break;
    if (Date.now() > deadline) {
      const err = new Error(`Could not acquire lock ${key}`);
      (err as { code?: string }).code = 'LOCK_TIMEOUT';
      throw err;
    }
    await new Promise((r) => setTimeout(r, delay + Math.random() * delay));
    delay = Math.min(delay * 2, 100);
  }
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE_LOCK, 1, key, token).catch(() => undefined);
  }
}
