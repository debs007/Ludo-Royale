import { env } from './config/env';
import { logger } from './config/logger';
import { buildApp } from './app';
import { closePool } from './database/pool';
import { redis } from './redis/client';
import { closeQueues } from './queues/queues';
import './tournaments/tournament.service'; // registers tournament result hook

const app = await buildApp();
await app.listen({ host: env.API_HOST, port: env.API_PORT });
logger.info({ port: env.API_PORT }, 'API server listening');

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  logger.info({ signal }, 'API shutting down');
  await app.close(); // stops accepting, waits for in-flight requests
  await Promise.allSettled([closeQueues(), closePool(), redis.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
