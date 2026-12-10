import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idempotent, parse, requireUser, userId } from '../middlewares/http';
import { auth } from '../services/auth.service';
import { notifications } from '../services/notification.service';
import { users } from '../services/user.service';
import { saveImage } from '../services/upload.service';
import { matches } from '../matches/match.service';
import { matchmaking } from '../matchmaking/matchmaking.service';
import { runtime } from '../matches/match.runtime';
import { tournaments } from '../tournaments/tournament.service';
import { recharge, utrSchema } from '../services/recharge.service';
import { Errors } from '../utils/errors';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const cursor = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), before: z.coerce.number().int().optional() });

export async function playerRoutes(app: FastifyInstance) {
  // Encapsulated plugin: every route registered here requires an authenticated player.
  app.addHook('preHandler', requireUser);

  // ── account ──
  app.post('/auth/logout', async (req) => {
    await auth.logout(req.user!.sessionId, userId(req));
    return { ok: true };
  });
  app.get('/auth/sessions', async (req) => ({ items: await auth.listSessions(userId(req)) }));
  app.delete('/auth/sessions/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await auth.revokeSession(userId(req), id);
    return { ok: true };
  });
  app.post('/auth/google/link', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ credential: z.string().min(100).max(4096) }), req.body);
    return auth.linkGoogle(userId(req), b.credential);
  });

  app.get('/me', async (req) => users.me(userId(req)));
  app.get('/home', async (req) => users.home(userId(req)));
  app.patch('/me/profile', async (req) => {
    const b = parse(
      z.object({
        displayName: z.string().trim().min(2).max(40).regex(/^[\p{L}\p{N} _.'-]+$/u, 'Display name contains invalid characters').optional(),
        avatarUrl: z.string().max(500).nullable().optional(),
        bio: z.string().trim().max(160).nullable().optional(),
        country: z.string().length(2).toUpperCase().nullable().optional(),
      }),
      req.body,
    );
    return users.updateProfile(userId(req), b);
  });
  app.post('/me/avatar', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const file = await req.file();
    if (!file) throw Errors.validation({ file: 'An image file is required' });
    const url = await saveImage(file, 'avatars');
    return users.updateProfile(userId(req), { avatarUrl: url });
  });
  app.get('/me/wallet', async (req) => (await users.me(userId(req))).wallet);
  app.get('/me/transactions', async (req) => {
    const q = parse(cursor, req.query);
    return { items: await users.transactions(userId(req), q.limit, q.before) };
  });
  app.get('/me/matches', async (req) => {
    const q = parse(cursor, req.query);
    return { items: await matches.history(userId(req), q.limit, q.before) };
  });
  app.get('/me/tournaments', async (req) => ({ items: await users.tournamentHistory(userId(req)) }));

  app.post('/rewards/daily/claim', async (req, reply) => idempotent(req, reply, 'daily_claim', () => users.claimDaily(userId(req))));

  app.get('/notifications', async (req) => {
    const q = parse(cursor, req.query);
    return notifications.list(userId(req), q.limit, q.before);
  });
  app.post('/notifications/read', async (req) => {
    const b = parse(z.object({ ids: z.union([z.literal('all'), z.array(z.number().int()).max(200)]) }), req.body);
    await notifications.markRead(userId(req), b.ids);
    return { ok: true };
  });
  app.post('/push/subscribe', async (req) => {
    const b = parse(z.object({ endpoint: z.string().url().max(700), keys: z.object({ p256dh: z.string().max(255), auth: z.string().max(255) }) }), req.body);
    await notifications.subscribePush(userId(req), b);
    return { ok: true };
  });

  // ── matchmaking & matches ──
  app.post('/matchmaking/join', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ categoryId: z.number().int().positive() }), req.body);
    return idempotent(req, reply, 'mm_join', () => matchmaking.join(userId(req), b.categoryId), 201);
  });
  app.post('/matchmaking/cancel', async (req, reply) => idempotent(req, reply, 'mm_cancel', () => matchmaking.cancel(userId(req))));
  app.get('/matchmaking/status', async (req) => matchmaking.status(userId(req)));

  // Practice: free, instant match. (/matches/bot is the pre-rename path, kept for clients that haven't updated yet.)
  for (const path of ['/matches/practice', '/matches/bot']) {
    app.post(path, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
      const b = parse(z.object({ categoryId: z.number().int().positive() }), req.body);
      return idempotent(req, reply, 'practice_match', () => matchmaking.startPractice(userId(req), b.categoryId), 201);
    });
  }
  app.get('/matches/active', async (req) => ({ match: await matches.activeMatchFor(userId(req)) }));
  app.get('/matches/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const live = await runtime.get(id);
    if (live && (live.status === 'active' || live.status === 'waiting')) {
      if (!live.seats.some((s) => s.userId === userId(req))) throw Errors.forbidden();
      return { live: await runtime.snapshot(id, userId(req)) };
    }
    return { summary: await matches.playerSummary(id, userId(req)) };
  });

  // ── coin recharge (UPI, admin-approved) ──
  app.get('/recharge', async (req) => recharge.options(userId(req)));
  app.post('/recharge/requests', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ packId: z.number().int().positive(), utr: utrSchema }), req.body);
    return idempotent(req, reply, 'recharge_submit', () => recharge.submit(userId(req), b.packId, b.utr), 201);
  });

  // ── tournaments ──
  app.post('/tournaments/:id/register', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    return idempotent(req, reply, `t_register_${id}`, () => tournaments.register(id, userId(req)), 201);
  });
  app.post('/tournaments/:id/withdraw', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    return idempotent(req, reply, `t_withdraw_${id}`, () => tournaments.withdraw(id, userId(req)));
  });
}
