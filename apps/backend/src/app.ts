import path from 'node:path';
import Fastify, { type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { env, isProd } from './config/env';
import { logger } from './config/logger';
import { pool } from './database/pool';
import { redis } from './redis/client';
import { AppError } from './utils/errors';
import { publicRoutes } from './routes/public.routes';
import { playerRoutes } from './routes/player.routes';
import { adminRoutes } from './routes/admin.routes';

export async function buildApp() {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 256 * 1024,
    requestIdHeader: 'x-request-id',
  });

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } });
  await app.register(cors, {
    origin: env.CORS_ORIGINS.split(',').map((s) => s.trim()),
    credentials: true,
    allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-request-id'],
    exposedHeaders: ['idempotent-replayed', 'x-request-id'],
  });
  await app.register(rateLimit, {
    global: true,
    max: 240,
    timeWindow: '1 minute',
    redis,
    nameSpace: 'rl:http:',
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      return auth ? `tok:${auth.slice(-24)}` : `ip:${req.ip}`;
    },
    errorResponseBuilder: (_req, ctx) => ({ statusCode: 429, error: { code: 'RATE_LIMITED', message: `Too many requests. Retry in ${Math.ceil(ctx.ttl / 1000)}s` } }),
  });
  await app.register(multipart, { limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 10 } });
  if (!isProd) {
    await app.register(fastifyStatic, { root: path.resolve(env.UPLOAD_DIR), prefix: `${env.UPLOAD_PUBLIC_PATH}/`, decorateReply: false });
  }

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      if (err.status >= 500) req.log.error({ err }, err.message);
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if ((err as FastifyError).statusCode === 429) return reply.code(429).send(err);
    if ((err as FastifyError).validation) {
      return reply.code(422).send({ error: { code: 'VALIDATION_ERROR', message: err.message } });
    }
    if ((err as FastifyError).statusCode && (err as FastifyError).statusCode! < 500) {
      return reply.code((err as FastifyError).statusCode!).send({ error: { code: (err as FastifyError).code ?? 'BAD_REQUEST', message: err.message } });
    }
    if ((err as { code?: string }).code === 'LOCK_TIMEOUT') {
      return reply.code(503).send({ error: { code: 'BUSY', message: 'Server is busy, please retry' } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

  app.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }));
  app.get('/ready', async (_req, reply) => {
    try {
      await pool.query('SELECT 1');
      await redis.ping();
      return { status: 'ready' };
    } catch (err) {
      return reply.code(503).send({ status: 'not_ready', error: (err as Error).message });
    }
  });

  await app.register(publicRoutes, { prefix: '/api/v1' });
  await app.register(playerRoutes, { prefix: '/api/v1' });
  await app.register(adminRoutes, { prefix: '/api/v1/admin' });
  return app;
}
