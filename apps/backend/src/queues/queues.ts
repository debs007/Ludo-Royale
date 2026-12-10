import { Queue, type JobsOptions } from 'bullmq';
import { execute, pool } from '../database/pool';
import { createBullConnection } from '../redis/client';
import { env } from '../config/env';

export const QUEUE_NAMES = {
  match: 'match',
  matchmaking: 'matchmaking',
  tournament: 'tournament',
  system: 'system',
} as const;
export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export type JobPayloads = {
  'match.turn-timeout': { matchId: string; version: number };
  'match.bot-action': { matchId: string; version: number };
  'match.disconnect-grace': { matchId: string; userId: number; disconnectedAt: number };
  'match.start': { matchId: string };
  'match.duration-limit': { matchId: string };
  'match.settle': { matchId: string };
  'matchmaking.ticket-timeout': { ticketId: string; categoryId: number };
  'tournament.open-registration': { tournamentId: number };
  'tournament.close-registration': { tournamentId: number };
  'tournament.start-due-matches': { tournamentId: number };
  'tournament.finalize': { tournamentId: number };
  'tournament.refund-all': { tournamentId: number; reason: string };
  'system.push': { userId: number; title: string; body: string; data?: Record<string, unknown> };
  'system.recovery-sweep': Record<string, never>;
  'system.cleanup': Record<string, never>;
  'system.daily-report': Record<string, never>;
};
export type JobName = keyof JobPayloads;

const prefix = `${env.REDIS_PREFIX}bull`;
const queues = new Map<QueueName, Queue>();

export function queueFor(name: QueueName): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, {
      connection: createBullConnection(`queue:${name}`),
      prefix,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 5000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
    queues.set(name, q);
  }
  return q;
}

export const bullPrefix = prefix;

function queueOf(job: JobName): QueueName {
  return job.split('.')[0] as QueueName;
}

/**
 * Enqueue a job. `jobId` makes enqueueing idempotent (BullMQ ignores a duplicate id).
 * `durable` additionally writes a job_records row so the recovery sweep can audit/re-enqueue it.
 */
export async function enqueue<N extends JobName>(
  name: N,
  data: JobPayloads[N],
  opts: { delayMs?: number; jobId?: string; durable?: boolean; attempts?: number; priority?: number } = {},
) {
  const jobOpts: JobsOptions = {
    delay: Math.max(0, Math.round(opts.delayMs ?? 0)),
    jobId: opts.jobId?.replace(/:/g, '_'),
    attempts: opts.attempts,
    priority: opts.priority,
  };
  if (opts.durable && opts.jobId) {
    await execute(
      pool,
      `INSERT INTO job_records (queue, job_name, dedupe_key, payload, status, run_at)
       VALUES (?, ?, ?, CAST(? AS JSON), 'scheduled', DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MICROSECOND))
       ON DUPLICATE KEY UPDATE payload = VALUES(payload), run_at = VALUES(run_at),
         status = IF(status IN ('completed','dead'), status, 'scheduled')`,
      [queueOf(name), name, opts.jobId, JSON.stringify(data), Math.round((opts.delayMs ?? 0) * 1000)],
    );
  }
  return queueFor(queueOf(name)).add(name, data, jobOpts);
}

export async function markJobRecord(dedupeKey: string, status: 'running' | 'completed' | 'failed' | 'dead', error?: string) {
  await execute(
    pool,
    `UPDATE job_records SET status = ?, attempts = attempts + IF(? = 'running', 1, 0), last_error = ?,
       completed_at = IF(? = 'completed', UTC_TIMESTAMP(3), completed_at) WHERE dedupe_key = ?`,
    [status, status, error ?? null, status, dedupeKey],
  );
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
}
