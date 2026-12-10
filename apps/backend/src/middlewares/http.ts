import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { ZodTypeAny, z } from 'zod';
import { admins, type AdminContext, type Permission } from '../services/admin.service';
import { auth } from '../services/auth.service';
import { runIdempotent } from '../services/idempotency.service';
import { AppError, Errors } from '../utils/errors';

declare module 'fastify' {
  interface FastifyRequest {
    user?: { userId: number; sessionId: number; guest: boolean };
    admin?: AdminContext;
  }
}

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw Errors.validation(r.error.flatten());
  return r.data;
}

function bearer(req: FastifyRequest) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw Errors.unauthorized();
  return h.slice(7);
}

export const requireUser: preHandlerHookHandler = async (req) => {
  req.user = await auth.authenticate(bearer(req));
};

export function requireAdmin(...perms: Permission[]): preHandlerHookHandler {
  return async (req) => {
    const ctx = await admins.authenticate(bearer(req));
    const missing = perms.filter((p) => !ctx.permissions.has(p));
    if (missing.length) throw Errors.forbidden(`Missing permission: ${missing.join(', ')}`);
    req.admin = ctx;
  };
}

export const userId = (req: FastifyRequest) => {
  if (!req.user) throw Errors.unauthorized();
  return req.user.userId;
};

export const adminCtx = (req: FastifyRequest) => {
  if (!req.admin) throw Errors.unauthorized();
  return { adminId: req.admin.adminId, ip: req.ip, userAgent: req.headers['user-agent'] };
};

/**
 * Wraps a financial/game-critical handler with idempotency. Clients send `Idempotency-Key`.
 * Replays return the original status/body with header `Idempotent-Replayed: true`.
 */
export async function idempotent(req: FastifyRequest, reply: FastifyReply, scope: string, fn: () => Promise<unknown>, status = 200) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string') throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required for this operation', 400);
  const owner = req.admin ? { type: 'admin' as const, id: req.admin.adminId } : { type: 'user' as const, id: userId(req) };
  const res = await runIdempotent(owner, scope, key, { params: req.params, body: req.body }, async () => ({ status, body: await fn() }));
  if (res.replayed) reply.header('Idempotent-Replayed', 'true');
  return reply.code(res.status).send(res.body);
}

export const pageQuery = (q: Record<string, unknown>) => ({
  page: Math.max(1, Number(q.page ?? 1) || 1),
  pageSize: Math.min(100, Math.max(1, Number(q.pageSize ?? 20) || 20)),
});
