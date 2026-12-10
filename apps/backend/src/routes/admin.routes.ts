import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { adminCtx, idempotent, pageQuery, parse, requireAdmin } from '../middlewares/http';
import { admins, audit, PERMISSIONS } from '../services/admin.service';
import { settings } from '../services/settings.service';
import { packInput, recharge } from '../services/recharge.service';
import { saveImage, type UploadKind } from '../services/upload.service';
import { execute, pool, query } from '../database/pool';
import { botInput, bots, sampleCsv } from '../bots/bot.service';
import { categories, categoryInput } from '../matches/category.service';
import { matches } from '../matches/match.service';
import { runtime } from '../matches/match.runtime';
import { tournamentInput, tournaments } from '../tournaments/tournament.service';
import { AppError, Errors } from '../utils/errors';
import { redis, keys } from '../redis/client';

const idParam = z.object({ id: z.coerce.number().int().positive() });
/** Sensitive actions must carry an explicit confirmation and a reason (stored in the audit log). */
const confirmed = z.object({ confirm: z.literal(true, { errorMap: () => ({ message: 'Confirmation required' }) }), reason: z.string().trim().min(3).max(500) });

const bannerInput = z.object({
  title: z.string().trim().min(1).max(100),
  subtitle: z.string().max(200).nullable().optional(),
  imageUrl: z.string().max(500).nullable().optional(),
  placement: z.enum(['home_slider', 'home_promo', 'tournament']).default('home_slider'),
  linkType: z.enum(['none', 'tournament', 'screen', 'url']).default('none'),
  linkValue: z.string().max(500).nullable().optional(),
  sortOrder: z.number().int().default(0),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  status: z.enum(['active', 'inactive']).default('active'),
});
const announcementInput = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  level: z.enum(['info', 'promo', 'warning']).default('info'),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  status: z.enum(['active', 'inactive']).default('active'),
});

async function upload(req: FastifyRequest, kind: UploadKind) {
  const file = await req.file();
  if (!file) throw Errors.validation({ file: 'File is required' });
  return saveImage(file, kind);
}

export async function adminRoutes(app: FastifyInstance) {
  // ── auth ──
  app.post('/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(72) }), req.body);
    const r = await admins.login(b.email, b.password, req.ip);
    return { token: r.token, expiresIn: r.expiresIn, admin: { ...r.admin, permissions: [...r.admin.permissions] } };
  });
  app.post('/auth/logout', { preHandler: requireAdmin() }, async (req) => {
    await admins.logout(req.admin!.sessionId);
    return { ok: true };
  });
  app.get('/me', { preHandler: requireAdmin() }, async (req) => ({ ...req.admin!, permissions: [...req.admin!.permissions] }));

  // ── dashboard & reports ──
  app.get('/dashboard', { preHandler: requireAdmin('dashboard.view') }, async () => admins.dashboard());
  app.get('/reports', { preHandler: requireAdmin('reports.view') }, async (req) => {
    const q = parse(z.object({ from: z.string().date(), to: z.string().date() }), req.query);
    return admins.reports(`${q.from} 00:00:00`, `${q.to} 23:59:59`);
  });
  app.get('/audit-logs', { preHandler: requireAdmin('audit.view') }, async (req) => {
    const q = req.query as Record<string, string>;
    return { items: await admins.auditLogs({ ...pageQuery(q), adminId: q.adminId ? Number(q.adminId) : undefined, entityType: q.entityType }) };
  });

  // ── users ──
  app.get('/users', { preHandler: requireAdmin('users.view') }, async (req) => {
    const q = req.query as Record<string, string>;
    return admins.users({ ...pageQuery(q), search: q.search?.trim() || undefined, status: q.status || undefined });
  });
  app.get('/users/:id', { preHandler: requireAdmin('users.view') }, async (req) => admins.userDetail(parse(idParam, req.params).id));
  app.get('/users/:id/transactions', { preHandler: requireAdmin('users.view') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return { items: await query(pool, 'SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 200', [id]) };
  });
  app.get('/users/:id/matches', { preHandler: requireAdmin('users.view') }, async (req) => ({ items: await matches.history(parse(idParam, req.params).id, 100) }));
  app.patch('/users/:id', { preHandler: requireAdmin('users.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ displayName: z.string().trim().min(2).max(40).optional(), username: z.string().regex(/^[A-Za-z0-9_]{3,20}$/).optional() }), req.body);
    await admins.updateUser(id, b);
    await audit(adminCtx(req), 'user.update', { type: 'user', id }, { after: b });
    return { ok: true };
  });
  app.post('/users/:id/status', { preHandler: requireAdmin('users.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(confirmed.extend({ status: z.enum(['active', 'suspended', 'banned']) }), req.body);
    await admins.setUserStatus(id, b.status, b.status === 'active' ? null : b.reason);
    await audit(adminCtx(req), `user.${b.status}`, { type: 'user', id }, { after: { status: b.status }, reason: b.reason });
    return { ok: true };
  });
  app.post('/users/:id/points', { preHandler: requireAdmin('wallet.adjust') }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const b = parse(confirmed.extend({ amount: z.number().int().refine((n) => n !== 0), password: z.string().optional() }), req.body);
    if (Math.abs(b.amount) >= 10_000) {
      if (!b.password) throw new AppError('PASSWORD_CONFIRMATION_REQUIRED', 'Large adjustments require your password', 403);
      await admins.verifyPassword(req.admin!.adminId, b.password);
    }
    const key = req.headers['idempotency-key'];
    return idempotent(req, reply, `adjust_${id}`, async () => {
      const r = await admins.adjustPoints(req.admin!.adminId, id, b.amount, b.reason, `${req.admin!.adminId}:${key}`);
      await audit(adminCtx(req), 'wallet.adjust', { type: 'user', id }, { before: r.before, after: { ...r.after, amount: b.amount }, reason: b.reason });
      return r;
    });
  });

  // ── bots ──
  app.get('/bots', { preHandler: requireAdmin('bots.view') }, async (req) => {
    const q = req.query as Record<string, string>;
    return bots.list({ ...pageQuery(q), search: q.search || undefined, status: q.status || undefined, difficulty: q.difficulty || undefined });
  });
  app.get('/bots/stats', { preHandler: requireAdmin('bots.view') }, async () => bots.stats());
  app.get('/bots/sample.csv', { preHandler: requireAdmin('bots.view') }, async (_req, reply) =>
    reply.header('content-type', 'text/csv').header('content-disposition', 'attachment; filename="bots-sample.csv"').send(sampleCsv()),
  );
  app.get('/bots/:id', { preHandler: requireAdmin('bots.view') }, async (req) => bots.get(parse(idParam, req.params).id));
  app.post('/bots', { preHandler: requireAdmin('bots.manage') }, async (req, reply) => {
    const b = parse(botInput, req.body);
    const id = await bots.create(b, req.admin!.adminId);
    await audit(adminCtx(req), 'bot.create', { type: 'bot', id }, { after: b });
    return reply.code(201).send({ id });
  });
  app.patch('/bots/:id', { preHandler: requireAdmin('bots.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(botInput.partial(), req.body);
    const before = await bots.get(id);
    await bots.update(id, b);
    await audit(adminCtx(req), 'bot.update', { type: 'bot', id }, { before, after: b });
    return { ok: true };
  });
  app.delete('/bots/:id', { preHandler: requireAdmin('bots.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(confirmed, req.body ?? {});
    await bots.remove(id);
    await audit(adminCtx(req), 'bot.delete', { type: 'bot', id }, { reason: b.reason });
    return { ok: true };
  });
  // Stored with player avatars so an opponent's picture URL looks the same whoever they are.
  app.post('/bots/upload-image', { preHandler: requireAdmin('bots.manage') }, async (req) => ({ url: await upload(req, 'avatars') }));
  app.post('/bots/import/preview', { preHandler: requireAdmin('bots.manage') }, async (req) => {
    const file = await req.file();
    if (!file) throw Errors.validation({ file: 'CSV file is required' });
    const verify = (file.fields.verifyImages as { value?: string } | undefined)?.value === 'true';
    const text = (await file.toBuffer()).toString('utf8');
    const r = await bots.previewImport(file.filename, text, { verifyImages: verify, adminId: req.admin!.adminId });
    await audit(adminCtx(req), 'bot.import_preview', { type: 'bot_import', id: r.importId }, { after: { total: r.totalRows, valid: r.validCount, failed: r.failedCount } });
    return r;
  });
  app.post('/bots/import/:id/commit', { preHandler: requireAdmin('bots.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const r = await bots.commitImport(id, req.admin!.adminId);
    await audit(adminCtx(req), 'bot.import_commit', { type: 'bot_import', id }, { after: r });
    return r;
  });
  app.get('/bots/imports', { preHandler: requireAdmin('bots.view') }, async (req) => ({ items: await bots.imports(pageQuery(req.query as Record<string, unknown>).page) }));
  app.get('/bots/imports/:id/failed.csv', { preHandler: requireAdmin('bots.view') }, async (req, reply) => {
    const r = await bots.failedCsv(parse(idParam, req.params).id);
    return reply.header('content-type', 'text/csv').header('content-disposition', `attachment; filename="${r.filename.replace(/"/g, '')}"`).send(r.csv);
  });

  // ── match categories ──
  app.get('/categories', { preHandler: requireAdmin('categories.manage') }, async () => ({ items: await categories.listAll() }));
  app.post('/categories', { preHandler: requireAdmin('categories.manage') }, async (req, reply) => {
    const b = parse(categoryInput, req.body);
    const id = await categories.create(b);
    await audit(adminCtx(req), 'category.create', { type: 'category', id }, { after: b });
    return reply.code(201).send({ id });
  });
  app.put('/categories/:id', { preHandler: requireAdmin('categories.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(categoryInput, req.body);
    const before = await categories.get(id);
    await categories.update(id, b);
    await audit(adminCtx(req), 'category.update', { type: 'category', id }, { before, after: b });
    return { ok: true };
  });
  app.post('/categories/:id/status', { preHandler: requireAdmin('categories.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ status: z.enum(['active', 'inactive']) }), req.body);
    await categories.setStatus(id, b.status);
    await audit(adminCtx(req), `category.${b.status}`, { type: 'category', id });
    return { ok: true };
  });
  app.delete('/categories/:id', { preHandler: requireAdmin('categories.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(confirmed, req.body ?? {});
    await categories.remove(id);
    await audit(adminCtx(req), 'category.delete', { type: 'category', id }, { reason: b.reason });
    return { ok: true };
  });

  // ── matches ──
  app.get('/matches', { preHandler: requireAdmin('matches.view') }, async (req) => {
    const q = req.query as Record<string, string>;
    const { page, pageSize } = pageQuery(q);
    const where: string[] = ['1=1'];
    const params: unknown[] = [];
    if (q.status) (where.push('m.status = ?'), params.push(q.status));
    if (q.mode) (where.push('m.mode = ?'), params.push(q.mode));
    if (q.userId) (where.push('EXISTS (SELECT 1 FROM match_players x WHERE x.match_id = m.id AND x.user_id = ?)'), params.push(Number(q.userId)));
    const items = await query(
      pool,
      `SELECT m.id, m.mode, m.status, m.player_count, m.entry_fee, m.prize_pool, m.end_reason, m.settlement_status, m.created_at, m.started_at, m.ended_at,
         mc.name category_name, (SELECT COUNT(*) FROM match_players x WHERE x.match_id = m.id AND x.is_bot = 1) bots
       FROM matches m LEFT JOIN match_categories mc ON mc.id = m.category_id WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    return { items, page, pageSize };
  });
  app.get('/matches/:id', { preHandler: requireAdmin('matches.view') }, async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const d = await matches.detail(id, true);
    const live = await runtime.get(id);
    return { ...d, live: live ? await runtime.snapshot(id, null) : null };
  });
  app.post('/matches/:id/cancel', { preHandler: requireAdmin('matches.manage') }, async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const b = parse(confirmed, req.body ?? {});
    const r = await matches.cancelAndRefund(id, `admin: ${b.reason}`);
    await audit(adminCtx(req), 'match.cancel', { type: 'match', id }, { after: r, reason: b.reason });
    return r;
  });

  // ── tournaments ──
  app.get('/tournaments', { preHandler: requireAdmin('tournaments.view') }, async (req) => ({ items: await tournaments.adminList((req.query as Record<string, string>).status) }));
  app.get('/tournaments/:id', { preHandler: requireAdmin('tournaments.view') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const t = await tournaments.get(id);
    const prizes = await query(pool, 'SELECT * FROM tournament_prizes WHERE tournament_id = ? ORDER BY place', [id]);
    return { tournament: t, prizes };
  });
  app.get('/tournaments/:id/participants', { preHandler: requireAdmin('tournaments.view') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return { items: await tournaments.participants(id, pageQuery(req.query as Record<string, unknown>).page, 100, true) };
  });
  app.get('/tournaments/:id/bracket', { preHandler: requireAdmin('tournaments.view') }, async (req) => tournaments.bracket(parse(idParam, req.params).id, true));
  app.post('/tournaments', { preHandler: requireAdmin('tournaments.manage') }, async (req, reply) => {
    const b = parse(tournamentInput, req.body);
    const id = await tournaments.create(b, req.admin!.adminId);
    await audit(adminCtx(req), 'tournament.create', { type: 'tournament', id }, { after: b });
    return reply.code(201).send({ id });
  });
  app.put('/tournaments/:id', { preHandler: requireAdmin('tournaments.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(tournamentInput, req.body);
    const before = await tournaments.get(id);
    await tournaments.update(id, b);
    await audit(adminCtx(req), 'tournament.update', { type: 'tournament', id }, { before, after: b });
    return { ok: true };
  });
  app.post('/tournaments/:id/cancel', { preHandler: requireAdmin('tournaments.manage') }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const b = parse(confirmed, req.body ?? {});
    return idempotent(req, reply, `t_cancel_${id}`, async () => {
      const r = await tournaments.cancel(id, b.reason);
      await audit(adminCtx(req), 'tournament.cancel', { type: 'tournament', id }, { after: r, reason: b.reason });
      return r;
    });
  });
  app.post('/tournaments/:id/close-registration', { preHandler: requireAdmin('tournaments.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(confirmed, req.body ?? {});
    await execute(pool, 'UPDATE tournaments SET registration_closes_at = LEAST(registration_closes_at, UTC_TIMESTAMP(3)) WHERE id = ?', [id]);
    const r = await tournaments.closeRegistration(id);
    await audit(adminCtx(req), 'tournament.close_registration', { type: 'tournament', id }, { reason: b.reason });
    return { action: r.action };
  });
  app.post('/uploads/:kind', { preHandler: requireAdmin('content.manage') }, async (req) => {
    const { kind } = parse(z.object({ kind: z.enum(['banners', 'tournaments', 'bots']) }), req.params);
    return { url: await upload(req, kind === 'bots' ? 'avatars' : kind) };
  });

  // ── coin recharge ──
  app.get('/recharge/requests', { preHandler: requireAdmin('recharge.manage') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const status = z.enum(['pending', 'approved', 'rejected']).optional().parse(q.status || undefined);
    return recharge.listRequests({ ...pageQuery(q), status, search: q.search?.trim() || undefined });
  });
  app.post('/recharge/requests/:id/:decision', { preHandler: requireAdmin('recharge.manage') }, async (req) => {
    const { id, decision } = parse(z.object({ id: z.coerce.number().int().positive(), decision: z.enum(['approve', 'reject']) }), req.params);
    const b = parse(z.object({ note: z.string().trim().max(255).nullable().optional() }), req.body ?? {});
    if (decision === 'reject' && !b.note) throw new AppError('VALIDATION_ERROR', 'Give the player a reason for rejecting', 422);
    const r = await recharge.decide(req.admin!.adminId, id, decision, b.note);
    await audit(adminCtx(req), `recharge.${decision}`, { type: 'recharge_request', id }, { after: r, reason: b.note ?? undefined });
    return r;
  });
  app.get('/recharge/packs', { preHandler: requireAdmin('recharge.manage') }, async () => ({ items: await recharge.listPacks() }));
  app.post('/recharge/packs', { preHandler: requireAdmin('recharge.manage') }, async (req, reply) => {
    const b = parse(packInput, req.body);
    const id = await recharge.createPack(b);
    await audit(adminCtx(req), 'recharge.pack_create', { type: 'recharge_pack', id }, { after: b });
    return reply.status(201).send({ id });
  });
  app.put('/recharge/packs/:id', { preHandler: requireAdmin('recharge.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(packInput, req.body);
    await recharge.updatePack(id, b);
    await audit(adminCtx(req), 'recharge.pack_update', { type: 'recharge_pack', id }, { after: b });
    return { ok: true };
  });
  app.delete('/recharge/packs/:id', { preHandler: requireAdmin('recharge.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await recharge.removePack(id);
    await audit(adminCtx(req), 'recharge.pack_delete', { type: 'recharge_pack', id }, {});
    return { ok: true };
  });

  // ── content ──
  app.get('/banners', { preHandler: requireAdmin('content.manage') }, async () => ({ items: await query(pool, 'SELECT * FROM banners ORDER BY placement, sort_order, id DESC') }));
  app.post('/banners', { preHandler: requireAdmin('content.manage') }, async (req, reply) => {
    const b = parse(bannerInput, req.body);
    const r = await execute(
      pool,
      'INSERT INTO banners (title, subtitle, image_url, placement, link_type, link_value, sort_order, starts_at, ends_at, status) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [b.title, b.subtitle ?? null, b.imageUrl ?? null, b.placement, b.linkType, b.linkValue ?? null, b.sortOrder, b.startsAt ?? null, b.endsAt ?? null, b.status],
    );
    await audit(adminCtx(req), 'banner.create', { type: 'banner', id: r.insertId }, { after: b });
    return reply.code(201).send({ id: r.insertId });
  });
  app.put('/banners/:id', { preHandler: requireAdmin('content.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(bannerInput, req.body);
    await execute(
      pool,
      'UPDATE banners SET title=?, subtitle=?, image_url=?, placement=?, link_type=?, link_value=?, sort_order=?, starts_at=?, ends_at=?, status=? WHERE id=?',
      [b.title, b.subtitle ?? null, b.imageUrl ?? null, b.placement, b.linkType, b.linkValue ?? null, b.sortOrder, b.startsAt ?? null, b.endsAt ?? null, b.status, id],
    );
    await audit(adminCtx(req), 'banner.update', { type: 'banner', id }, { after: b });
    return { ok: true };
  });
  app.delete('/banners/:id', { preHandler: requireAdmin('content.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await execute(pool, 'DELETE FROM banners WHERE id = ?', [id]);
    await audit(adminCtx(req), 'banner.delete', { type: 'banner', id });
    return { ok: true };
  });
  app.get('/announcements', { preHandler: requireAdmin('content.manage') }, async () => ({ items: await query(pool, 'SELECT * FROM announcements ORDER BY id DESC LIMIT 200') }));
  app.post('/announcements', { preHandler: requireAdmin('content.manage') }, async (req, reply) => {
    const b = parse(announcementInput, req.body);
    const r = await execute(pool, 'INSERT INTO announcements (title, body, level, starts_at, ends_at, status) VALUES (?,?,?,?,?,?)', [
      b.title, b.body, b.level, b.startsAt ?? null, b.endsAt ?? null, b.status,
    ]);
    await audit(adminCtx(req), 'announcement.create', { type: 'announcement', id: r.insertId }, { after: b });
    return reply.code(201).send({ id: r.insertId });
  });
  app.put('/announcements/:id', { preHandler: requireAdmin('content.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(announcementInput, req.body);
    await execute(pool, 'UPDATE announcements SET title=?, body=?, level=?, starts_at=?, ends_at=?, status=? WHERE id=?', [
      b.title, b.body, b.level, b.startsAt ?? null, b.endsAt ?? null, b.status, id,
    ]);
    await audit(adminCtx(req), 'announcement.update', { type: 'announcement', id }, { after: b });
    return { ok: true };
  });
  app.delete('/announcements/:id', { preHandler: requireAdmin('content.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await execute(pool, 'DELETE FROM announcements WHERE id = ?', [id]);
    await audit(adminCtx(req), 'announcement.delete', { type: 'announcement', id });
    return { ok: true };
  });

  // ── settings ──
  app.get('/settings', { preHandler: requireAdmin('settings.manage') }, async () => ({ items: await settings.all() }));
  app.put('/settings/:key', { preHandler: requireAdmin('settings.manage') }, async (req) => {
    const { key } = parse(z.object({ key: z.string().max(64) }), req.params);
    const b = parse(z.object({ value: z.unknown(), reason: z.string().trim().min(3).max(500) }), req.body);
    const before = await settings.get(key as never).catch(() => null);
    const value = await settings.set(key, b.value, req.admin!.adminId);
    await audit(adminCtx(req), 'settings.update', { type: 'setting', id: key }, { before, after: value, reason: b.reason });
    return { key, value };
  });

  // ── admins & roles ──
  app.get('/admins', { preHandler: requireAdmin('admins.manage') }, async () => ({ items: await admins.list() }));
  app.post('/admins', { preHandler: requireAdmin('admins.manage') }, async (req, reply) => {
    const b = parse(z.object({ name: z.string().trim().min(2).max(80), email: z.string().email(), password: z.string().min(10).max(72), roleId: z.number().int() }), req.body);
    const id = await admins.create(b);
    await audit(adminCtx(req), 'admin.create', { type: 'admin', id }, { after: { name: b.name, email: b.email, roleId: b.roleId } });
    return reply.code(201).send({ id });
  });
  app.patch('/admins/:id', { preHandler: requireAdmin('admins.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ name: z.string().min(2).max(80).optional(), roleId: z.number().int().optional(), status: z.enum(['active', 'disabled']).optional(), password: z.string().min(10).max(72).optional() }), req.body);
    if (id === req.admin!.adminId && b.status === 'disabled') throw new AppError('SELF_DISABLE', 'You cannot disable your own account', 409);
    await admins.update(id, b);
    await audit(adminCtx(req), 'admin.update', { type: 'admin', id }, { after: { ...b, password: b.password ? '[changed]' : undefined } });
    return { ok: true };
  });
  app.get('/roles', { preHandler: requireAdmin('admins.manage') }, async () => ({ items: await admins.roles(), permissions: PERMISSIONS }));
  app.post('/roles', { preHandler: requireAdmin('admins.manage') }, async (req) => {
    const b = parse(z.object({ id: z.number().int().optional(), name: z.string().trim().min(2).max(50), description: z.string().max(255).optional(), permissions: z.array(z.string()) }), req.body);
    const id = await admins.saveRole(b);
    await audit(adminCtx(req), b.id ? 'role.update' : 'role.create', { type: 'role', id }, { after: b });
    return { id };
  });

  // ── live ops ──
  app.get('/live', { preHandler: requireAdmin('matches.view') }, async () => {
    const [online, active] = await Promise.all([
      redis.scard(keys.online()),
      query(pool, "SELECT COUNT(*) n, mode FROM matches WHERE status IN ('waiting','active') GROUP BY mode"),
    ]);
    return { online, active };
  });
}
