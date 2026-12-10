import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { QUICK_CHAT_PRESETS } from '@ludo/engine';
import { env } from '../config/env';
import { parse } from '../middlewares/http';
import { auth } from '../services/auth.service';
import { googleClientIds } from '../services/google.service';
import { settings } from '../services/settings.service';
import { leaderboard } from '../services/leaderboard.service';
import { notifications } from '../services/notification.service';
import { PRESET_AVATARS } from '../services/user.service';
import { categories } from '../matches/category.service';
import { tournaments } from '../tournaments/tournament.service';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'] });
const strictAuth = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

/** Optional auth: resolves the user if a valid token is present, otherwise anonymous. */
async function optionalUser(req: FastifyRequest) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return undefined;
  try {
    return (await auth.authenticate(h.slice(7))).userId;
  } catch {
    return undefined;
  }
}

export async function publicRoutes(app: FastifyInstance) {
  app.get('/config/public', async () => ({
    appName: env.APP_NAME,
    maintenance: await settings.get('platform.maintenance_mode'),
    maintenanceMessage: await settings.get('platform.maintenance_message'),
    googleClientId: googleClientIds()[0] ?? null,
    rules: await settings.get('game.rules'),
    turnTimeoutSeconds: await settings.get('game.turn_timeout_seconds'),
    maxMissedTurns: await settings.get('game.max_missed_turns'),
    rechargeEnabled: await settings.get('recharge.enabled'),
    animation: await settings.get('game.animation'),
    quickChat: QUICK_CHAT_PRESETS,
    avatars: PRESET_AVATARS,
    pushPublicKey: notifications.pushEnabled ? env.VAPID_PUBLIC_KEY : null,
  }));

  // ── auth: Google Sign-In ──
  app.post('/auth/google', strictAuth, async (req) => {
    const b = parse(z.object({ credential: z.string().min(100).max(4096), deviceId: z.string().max(128).optional() }), req.body);
    return auth.google(b.credential, meta(req), b.deviceId);
  });
  app.post('/auth/refresh', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ refreshToken: z.string().min(20).max(200) }), req.body);
    return auth.refresh(b.refreshToken, meta(req));
  });

  // ── catalogue (public, cached) ──
  app.get('/categories', async (req) => {
    // 'bot' is the pre-rename name of 'practice', accepted for clients that haven't updated yet.
    const q = parse(z.object({ mode: z.enum(['classic', 'practice', 'bot']).default('classic') }), req.query);
    return { items: await categories.listActive(q.mode === 'classic' ? 'classic' : 'bot') };
  });
  app.get('/tournaments', async (req) => ({ items: await tournaments.list(await optionalUser(req)) }));
  app.get('/tournaments/:id', async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int() }), req.params);
    return tournaments.detail(id, await optionalUser(req));
  });
  app.get('/tournaments/:id/bracket', async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int() }), req.params);
    return tournaments.bracket(id);
  });
  app.get('/tournaments/:id/participants', async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int() }), req.params);
    const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), req.query);
    return { items: await tournaments.participants(id, q.page) };
  });
  app.get('/leaderboard', async (req) => {
    const q = parse(z.object({ period: z.enum(['weekly', 'alltime']).default('weekly') }), req.query);
    return leaderboard.top(q.period, 50, await optionalUser(req));
  });
}
