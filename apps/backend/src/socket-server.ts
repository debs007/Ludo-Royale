import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { env } from './config/env';
import { logger } from './config/logger';
import { closePool } from './database/pool';
import { createRawClient, redis } from './redis/client';
import { closeQueues } from './queues/queues';
import { auth } from './services/auth.service';
import { realtime } from './sockets/realtime';
import { onConnection } from './sockets/socket.handlers';
import './tournaments/tournament.service'; // registers tournament result hook

/**
 * Real-time gateway. Run several instances behind Nginx (sticky by IP or websocket-only transport);
 * the Redis adapter fans events out across instances and all match state lives in Redis.
 */
const http = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', sockets: io.engine.clientsCount }));
  }
  res.writeHead(404).end();
});

const pub = createRawClient('io-pub');
const sub = pub.duplicate();
const io = new Server(http, {
  path: '/socket.io',
  cors: { origin: env.CORS_ORIGINS.split(',').map((s) => s.trim()), credentials: true },
  transports: ['websocket', 'polling'],
  pingInterval: 20_000,
  pingTimeout: 20_000,
  maxHttpBufferSize: 16 * 1024,
  // Reconnection is handled by the app protocol (match:reconnect returns the authoritative snapshot),
  // which works across instances; Socket.IO's connection-state recovery isn't supported by the Redis adapter.
  adapter: createAdapter(pub, sub, { key: `${env.REDIS_PREFIX}io` }),
});
realtime.attach(io);

io.use(async (socket, next) => {
  try {
    const token = (socket.handshake.auth?.token as string | undefined) ?? '';
    const user = await auth.authenticate(token);
    socket.data.userId = user.userId;
    socket.data.sessionId = user.sessionId;
    next();
  } catch {
    const err = new Error('UNAUTHORIZED') as Error & { data?: unknown };
    err.data = { code: 'UNAUTHORIZED', message: 'Sign in again' };
    next(err);
  }
});

io.on('connection', (socket) => {
  onConnection(io, socket).catch((err) => logger.error({ err }, 'connection setup failed'));
});

http.listen(env.SOCKET_PORT, env.SOCKET_HOST, () => logger.info({ port: env.SOCKET_PORT }, 'socket server listening'));

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'socket server shutting down');
  // Clients reconnect to another instance; match state is in Redis so nothing is lost.
  io.close();
  await Promise.allSettled([closeQueues(), closePool(), redis.quit(), pub.quit(), sub.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
