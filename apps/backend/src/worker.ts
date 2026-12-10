import { Worker, type Job } from 'bullmq';
import type { RowDataPacket } from 'mysql2/promise';
import { env } from './config/env';
import { logger } from './config/logger';
import { closePool, execute, pool, query } from './database/pool';
import { createBullConnection, redis } from './redis/client';
import { QUEUE_NAMES, bullPrefix, closeQueues, enqueue, markJobRecord, queueFor, type JobName, type JobPayloads } from './queues/queues';
import { runtime } from './matches/match.runtime';
import { matches } from './matches/match.service';
import { loadRuntime } from './matches/match.store';
import { matchmaking } from './matchmaking/matchmaking.service';
import { tournaments } from './tournaments/tournament.service';
import { notifications } from './services/notification.service';
import { leaderboard } from './services/leaderboard.service';
import { purgeExpiredIdempotencyKeys } from './services/idempotency.service';
import { wallet } from './wallet/wallet.service';

/**
 * Background worker: game timers (turn timeouts, bot moves, reconnection grace), matchmaking timeouts,
 * tournament lifecycle, push delivery and maintenance. Every handler is idempotent and re-checks
 * database / Redis state, so retries and duplicate deliveries are harmless.
 */
type Handlers = { [K in JobName]: (data: JobPayloads[K], job: Job) => Promise<unknown> };

const handlers: Handlers = {
  'match.turn-timeout': (d) => runtime.handleTurnTimeout(d.matchId, d.version),
  'match.bot-action': (d) => runtime.handleBotAction(d.matchId, d.version),
  // No longer scheduled (disconnected players just miss turns); kept so jobs queued before an upgrade drain cleanly.
  'match.disconnect-grace': async () => undefined,
  'match.start': (d) => runtime.start(d.matchId),
  'match.duration-limit': (d) => runtime.handleDurationLimit(d.matchId),
  'match.settle': (d) => matches.settle(d.matchId),
  'matchmaking.ticket-timeout': (d) => matchmaking.handleTimeout(d.ticketId, d.categoryId),
  'tournament.open-registration': (d) => tournaments.openRegistration(d.tournamentId),
  'tournament.close-registration': (d) => tournaments.closeRegistration(d.tournamentId),
  'tournament.start-due-matches': (d) => tournaments.startDueMatches(d.tournamentId),
  'tournament.finalize': (d) => tournaments.finalize(d.tournamentId),
  'tournament.refund-all': (d) => tournaments.refundAll(d.tournamentId, d.reason),
  'system.push': (d) => notifications.deliverPush(d.userId, d.title, d.body, d.data),
  'system.recovery-sweep': () => recoverySweep(),
  'system.cleanup': () => cleanup(),
  'system.daily-report': () => dailyReport(),
};

async function recoverySweep() {
  const out: Record<string, number> = {};
  // 1. Matches the DB thinks are live: restore lost Redis state, re-arm timers, settle finished ones.
  const live = await query<RowDataPacket & { id: string; status: string; created_at: Date }>(
    pool,
    "SELECT id, status, created_at FROM matches WHERE status IN ('waiting','active') AND created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 15 SECOND) LIMIT 500",
  );
  for (const m of live) {
    const rt = await loadRuntime(m.id);
    if (!rt) {
      await matches.cancelAndRefund(m.id, 'state_lost');
      out.cancelled = (out.cancelled ?? 0) + 1;
      continue;
    }
    if (rt.game.phase === 'finished' || rt.status === 'completed') {
      await matches.settle(m.id);
      out.settled = (out.settled ?? 0) + 1;
    } else if (rt.status === 'waiting' && Date.now() > rt.startsAt + 5000) {
      await runtime.start(m.id);
      out.started = (out.started ?? 0) + 1;
    } else if (await runtime.kick(m.id)) {
      out.kicked = (out.kicked ?? 0) + 1;
    }
  }
  // 2. Matchmaking tickets past their timeout.
  const tickets = await query<RowDataPacket & { id: string; category_id: number }>(
    pool,
    `SELECT t.id, t.category_id FROM matchmaking_tickets t JOIN match_categories c ON c.id = t.category_id
     WHERE t.status = 'queued' AND t.created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL c.matchmaking_timeout_seconds + 20 SECOND) LIMIT 200`,
  );
  for (const t of tickets) await matchmaking.handleTimeout(t.id, t.category_id);
  out.tickets = tickets.length;
  // 3. Durable jobs that never ran (e.g. Redis data loss): re-enqueue with the same id.
  const stale = await query<RowDataPacket & { job_name: JobName; dedupe_key: string; payload: unknown }>(
    pool,
    "SELECT job_name, dedupe_key, payload FROM job_records WHERE status IN ('scheduled','failed') AND run_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 MINUTE) LIMIT 200",
  );
  for (const j of stale) {
    const payload = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
    const existing = await queueFor(j.job_name.split('.')[0] as never).getJob(j.dedupe_key.replace(/:/g, '_'));
    if (!existing) await enqueue(j.job_name, payload as never, { jobId: j.dedupe_key });
  }
  out.requeued = stale.length;
  // 4. Tournament lifecycle.
  Object.assign(out, await tournaments.sweep());
  return out;
}

async function cleanup() {
  const idem = await purgeExpiredIdempotencyKeys();
  await execute(pool, 'DELETE FROM user_sessions WHERE expires_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 7 DAY) LIMIT 10000');
  await execute(pool, 'DELETE FROM notifications WHERE created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY) LIMIT 10000');
  await execute(pool, "DELETE FROM job_records WHERE status = 'completed' AND completed_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 DAY) LIMIT 10000");
  const lb = await leaderboard.rebuild();
  return { idem, lb };
}

async function dailyReport() {
  const [summary] = await query<RowDataPacket>(
    pool,
    `SELECT (SELECT COUNT(*) FROM users WHERE created_at >= UTC_DATE() - INTERVAL 1 DAY AND created_at < UTC_DATE()) signups,
            (SELECT COUNT(*) FROM matches WHERE created_at >= UTC_DATE() - INTERVAL 1 DAY AND created_at < UTC_DATE()) matches,
            (SELECT IFNULL(SUM(amount),0) FROM wallet_transactions WHERE type = 'match_commission' AND created_at >= UTC_DATE() - INTERVAL 1 DAY AND created_at < UTC_DATE()) commission`,
  );
  const integrity = await wallet.verifyIntegrity();
  if (integrity.unbalancedTransactions || integrity.mismatchedWallets) logger.error({ integrity }, 'LEDGER INTEGRITY CHECK FAILED');
  logger.info({ summary, integrity }, 'daily report');
  return { summary, integrity };
}

const workers: Worker[] = [];
for (const name of Object.values(QUEUE_NAMES)) {
  const w = new Worker(
    name,
    async (job) => {
      const handler = handlers[job.name as JobName] as (d: unknown, j: Job) => Promise<unknown>;
      if (!handler) throw new Error(`No handler for job ${job.name}`);
      if (job.opts.jobId) await markJobRecord(job.opts.jobId, 'running').catch(() => undefined);
      const result = await handler(job.data, job);
      if (job.opts.jobId) await markJobRecord(job.opts.jobId, 'completed').catch(() => undefined);
      return result ?? null;
    },
    {
      connection: createBullConnection(`worker:${name}`),
      prefix: bullPrefix,
      concurrency: name === 'match' ? env.WORKER_CONCURRENCY * 2 : env.WORKER_CONCURRENCY,
      lockDuration: 30_000,
    },
  );
  w.on('failed', async (job, err) => {
    if (!job) return;
    const final = job.attemptsMade >= (job.opts.attempts ?? 1);
    logger[final ? 'error' : 'warn']({ err, job: job.name, id: job.id, attempt: job.attemptsMade }, final ? 'job moved to dead-letter (failed set)' : 'job failed, will retry');
    if (job.opts.jobId) await markJobRecord(job.opts.jobId, final ? 'dead' : 'failed', err.message).catch(() => undefined);
  });
  workers.push(w);
}

// Repeatable maintenance jobs (idempotent registration).
await queueFor('system').upsertJobScheduler('recovery-sweep', { every: 60_000 }, { name: 'system.recovery-sweep', data: {} });
await queueFor('system').upsertJobScheduler('cleanup', { pattern: '17 * * * *' }, { name: 'system.cleanup', data: {} });
await queueFor('system').upsertJobScheduler('daily-report', { pattern: '5 0 * * *', tz: 'UTC' }, { name: 'system.daily-report', data: {} });
logger.info({ queues: Object.values(QUEUE_NAMES), concurrency: env.WORKER_CONCURRENCY }, 'worker started');

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'worker shutting down: finishing active jobs');
  await Promise.allSettled(workers.map((w) => w.close())); // waits for in-flight jobs
  await Promise.allSettled([closeQueues(), closePool(), redis.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
