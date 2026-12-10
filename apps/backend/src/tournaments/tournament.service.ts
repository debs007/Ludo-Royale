import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { generateBracket, nextPowerOfTwo, roundName, simulateGame, ServerEvents } from '@ludo/engine';
import { logger } from '../config/logger';
import { execute, pool, query, queryOne, withTransaction, type Db } from '../database/pool';
import { enqueue } from '../queues/queues';
import { keys, redis } from '../redis/client';
import { realtime } from '../sockets/realtime';
import { AppError, Errors } from '../utils/errors';
import { rollDice, secureShuffle } from '../utils/crypto';
import { SYS, wallet } from '../wallet/wallet.service';
import { botProfile, bots, type BotRow } from '../bots/bot.service';
import { notifications } from '../services/notification.service';
import { settings } from '../services/settings.service';
import { matches, setTournamentResultHandler } from '../matches/match.service';
import { runtime } from '../matches/match.runtime';
import type { MatchRuntime } from '../matches/match.types';
import { scheduleMatches } from './schedule';

export interface TournamentRow extends RowDataPacket {
  id: number;
  name: string;
  banner_url: string | null;
  description: string | null;
  rules_text: string | null;
  entry_fee: number;
  max_participants: number;
  min_participants: number;
  registration_opens_at: Date;
  registration_closes_at: Date;
  starts_at: Date;
  ends_at: Date | null;
  round_interval_minutes: number;
  check_in_seconds: number;
  max_matches_per_day: number;
  bot_fill_enabled: number;
  bot_fill_difficulty: 'easy' | 'medium' | 'hard' | 'expert';
  third_place_match: number;
  prize_pool: number;
  status: 'draft' | 'scheduled' | 'registration_open' | 'registration_closed' | 'in_progress' | 'completed' | 'cancelled';
  is_featured: number;
  participant_count: number;
  bracket_size: number | null;
  total_rounds: number | null;
  current_round: number | null;
}

interface TMatchRow extends RowDataPacket {
  id: number;
  tournament_id: number;
  round_number: number;
  position: number;
  bracket_key: string;
  participant_a_id: number | null;
  participant_b_id: number | null;
  slot_a_resolved: number;
  slot_b_resolved: number;
  winner_participant_id: number | null;
  loser_participant_id: number | null;
  next_match_id: number | null;
  next_slot: 'A' | 'B' | null;
  loser_next_match_id: number | null;
  loser_next_slot: 'A' | 'B' | null;
  is_third_place: number;
  match_id: string | null;
  status: 'pending' | 'ready' | 'in_progress' | 'completed' | 'walkover' | 'cancelled';
  scheduled_at: Date | null;
}

interface ParticipantRow extends RowDataPacket {
  id: number;
  tournament_id: number;
  user_id: number | null;
  bot_id: number | null;
  is_bot: number;
  status: string;
}

export const tournamentInput = z
  .object({
    name: z.string().trim().min(3).max(100),
    bannerUrl: z.string().max(500).nullable().optional(),
    description: z.string().max(5000).nullable().optional(),
    rulesText: z.string().max(10000).nullable().optional(),
    entryFee: z.number().int().min(0).max(10_000_000),
    maxParticipants: z.number().int().min(2).max(1000),
    minParticipants: z.number().int().min(2).max(1000).default(2),
    registrationOpensAt: z.coerce.date(),
    registrationClosesAt: z.coerce.date(),
    startsAt: z.coerce.date(),
    roundIntervalMinutes: z.number().int().min(2).max(1440).default(15),
    checkInSeconds: z.number().int().min(30).max(900).default(120),
    maxMatchesPerDay: z.number().int().min(1).max(500).default(500),
    botFillEnabled: z.boolean().default(false),
    botFillDifficulty: z.enum(['easy', 'medium', 'hard', 'expert']).default('medium'),
    thirdPlaceMatch: z.boolean().default(true),
    isFeatured: z.boolean().default(false),
    prizes: z.array(z.object({ place: z.number().int().min(1).max(3), amount: z.number().int().min(0).max(1_000_000_000) })).min(1).max(3),
    publish: z.boolean().default(true),
  })
  .superRefine((t, ctx) => {
    if (t.minParticipants > t.maxParticipants) ctx.addIssue({ code: 'custom', path: ['minParticipants'], message: 'Must be ≤ max participants' });
    if (t.registrationOpensAt >= t.registrationClosesAt) ctx.addIssue({ code: 'custom', path: ['registrationClosesAt'], message: 'Must be after registration opens' });
    if (t.registrationClosesAt > t.startsAt) ctx.addIssue({ code: 'custom', path: ['startsAt'], message: 'Must be at or after registration closes' });
    if (new Set(t.prizes.map((p) => p.place)).size !== t.prizes.length) ctx.addIssue({ code: 'custom', path: ['prizes'], message: 'Duplicate prize places' });
    if (t.prizes.some((p) => p.place === 3) && !t.thirdPlaceMatch) ctx.addIssue({ code: 'custom', path: ['prizes'], message: 'A 3rd-place prize needs the third-place match enabled' });
  });
export type TournamentInput = z.infer<typeof tournamentInput>;

const toMs = (d: Date | string) => new Date(d).getTime();

async function scheduleLifecycleJobs(t: { id: number; registrationOpensAt: Date; registrationClosesAt: Date }) {
  const now = Date.now();
  await enqueue('tournament.open-registration', { tournamentId: t.id }, { delayMs: toMs(t.registrationOpensAt) - now, jobId: `topen_${t.id}_${toMs(t.registrationOpensAt)}`, durable: true });
  await enqueue('tournament.close-registration', { tournamentId: t.id }, { delayMs: toMs(t.registrationClosesAt) - now, jobId: `tclose_${t.id}_${toMs(t.registrationClosesAt)}`, durable: true });
}

async function invalidateLists() {
  await redis.del(keys.tournamentsList());
}

async function participantDisplay(db: Db, ids: number[], admin = false) {
  if (!ids.length) return new Map<number, { name: string; avatarUrl: string | null; isBot?: boolean }>();
  const rows = await query<RowDataPacket & { id: number; is_bot: number; name: string; avatar_url: string | null }>(
    db,
    `SELECT tp.id, tp.is_bot, COALESCE(up.display_name, b.name) name, COALESCE(up.avatar_url, b.avatar_url) avatar_url
     FROM tournament_participants tp LEFT JOIN user_profiles up ON up.user_id = tp.user_id LEFT JOIN bots b ON b.id = tp.bot_id WHERE tp.id IN (?)`,
    [ids],
  );
  // Same shape for every participant: players never see who is a computer opponent (admins do).
  return new Map(rows.map((r) => [r.id, admin ? { name: r.name, avatarUrl: r.avatar_url, isBot: Boolean(r.is_bot) } : { name: r.name, avatarUrl: r.avatar_url }]));
}

export const tournaments = {
  // ── Admin ──────────────────────────────────────────────────────────────
  async create(input: TournamentInput, adminId: number | null) {
    const prizePool = input.prizes.reduce((s, p) => s + p.amount, 0);
    const id = await withTransaction(async (conn) => {
      const r = await execute(
        conn,
        `INSERT INTO tournaments (name, banner_url, description, rules_text, entry_fee, max_participants, min_participants, registration_opens_at,
          registration_closes_at, starts_at, round_interval_minutes, check_in_seconds, max_matches_per_day, bot_fill_enabled, bot_fill_difficulty,
          third_place_match, prize_pool, status, is_featured, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          input.name, input.bannerUrl ?? null, input.description ?? null, input.rulesText ?? null, input.entryFee, input.maxParticipants,
          input.minParticipants, input.registrationOpensAt, input.registrationClosesAt, input.startsAt, input.roundIntervalMinutes, input.checkInSeconds,
          input.maxMatchesPerDay, input.botFillEnabled ? 1 : 0, input.botFillDifficulty, input.thirdPlaceMatch ? 1 : 0, prizePool,
          input.publish ? 'scheduled' : 'draft', input.isFeatured ? 1 : 0, adminId,
        ],
      );
      for (const p of input.prizes) await execute(conn, 'INSERT INTO tournament_prizes (tournament_id, place, amount) VALUES (?,?,?)', [r.insertId, p.place, p.amount]);
      return r.insertId;
    });
    if (input.publish) await scheduleLifecycleJobs({ id, ...input });
    await invalidateLists();
    return id;
  },

  async update(id: number, input: TournamentInput) {
    const t = await this.get(id);
    if (!['draft', 'scheduled', 'registration_open'].includes(t.status)) throw Errors.conflict('TOURNAMENT_LOCKED', 'Tournament can no longer be edited');
    if (t.status === 'registration_open' && (input.entryFee !== Number(t.entry_fee) || input.maxParticipants < t.participant_count)) {
      throw Errors.conflict('TOURNAMENT_LOCKED', 'Entry fee cannot change and max participants cannot drop below registrations once registration is open');
    }
    const prizePool = input.prizes.reduce((s, p) => s + p.amount, 0);
    await withTransaction(async (conn) => {
      await execute(
        conn,
        `UPDATE tournaments SET name=?, banner_url=?, description=?, rules_text=?, entry_fee=?, max_participants=?, min_participants=?,
          registration_opens_at=?, registration_closes_at=?, starts_at=?, round_interval_minutes=?, check_in_seconds=?, max_matches_per_day=?,
          bot_fill_enabled=?, bot_fill_difficulty=?, third_place_match=?, prize_pool=?, is_featured=?,
          status = IF(status = 'draft' AND ?, 'scheduled', status) WHERE id = ?`,
        [
          input.name, input.bannerUrl ?? null, input.description ?? null, input.rulesText ?? null, input.entryFee, input.maxParticipants,
          input.minParticipants, input.registrationOpensAt, input.registrationClosesAt, input.startsAt, input.roundIntervalMinutes, input.checkInSeconds,
          input.maxMatchesPerDay, input.botFillEnabled ? 1 : 0, input.botFillDifficulty, input.thirdPlaceMatch ? 1 : 0, prizePool,
          input.isFeatured ? 1 : 0, input.publish ? 1 : 0, id,
        ],
      );
      await execute(conn, 'DELETE FROM tournament_prizes WHERE tournament_id = ?', [id]);
      for (const p of input.prizes) await execute(conn, 'INSERT INTO tournament_prizes (tournament_id, place, amount) VALUES (?,?,?)', [id, p.place, p.amount]);
    });
    if (input.publish || t.status !== 'draft') await scheduleLifecycleJobs({ id, ...input });
    await invalidateLists();
  },

  async get(id: number, db: Db = pool) {
    const t = await queryOne<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ? AND deleted_at IS NULL', [id]);
    if (!t) throw Errors.notFound('Tournament');
    return t;
  },

  async adminList(status?: string) {
    return query<TournamentRow>(
      pool,
      `SELECT * FROM tournaments WHERE deleted_at IS NULL ${status ? 'AND status = ?' : ''} ORDER BY starts_at DESC LIMIT 200`,
      status ? [status] : [],
    );
  },

  // ── Player ─────────────────────────────────────────────────────────────
  async list(userId?: number) {
    const rows = await query<TournamentRow & { registered: number | null }>(
      pool,
      `SELECT t.*, ${userId ? '(SELECT COUNT(*) FROM tournament_participants p WHERE p.tournament_id = t.id AND p.user_id = ? AND p.status <> \'withdrawn\')' : 'NULL'} registered
       FROM tournaments t WHERE t.deleted_at IS NULL AND (t.status IN ('scheduled','registration_open','registration_closed','in_progress')
         OR (t.status = 'completed' AND t.ends_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 7 DAY)))
       ORDER BY FIELD(t.status,'in_progress','registration_open','registration_closed','scheduled','completed'), t.is_featured DESC, t.starts_at LIMIT 100`,
      userId ? [userId] : [],
    );
    return rows.map((t) => this.publicView(t, t.registered === null ? undefined : Boolean(t.registered)));
  },

  publicView(t: TournamentRow, registered?: boolean) {
    return {
      id: t.id, name: t.name, bannerUrl: t.banner_url, description: t.description, rulesText: t.rules_text,
      entryFee: Number(t.entry_fee), maxParticipants: t.max_participants, minParticipants: t.min_participants,
      participantCount: t.participant_count, prizePool: Number(t.prize_pool), status: t.status, isFeatured: Boolean(t.is_featured),
      registrationOpensAt: t.registration_opens_at, registrationClosesAt: t.registration_closes_at, startsAt: t.starts_at, endsAt: t.ends_at,
      roundIntervalMinutes: t.round_interval_minutes, checkInSeconds: t.check_in_seconds,
      thirdPlaceMatch: Boolean(t.third_place_match),
      totalRounds: t.total_rounds, currentRound: t.current_round, registered,
    };
  },

  async detail(id: number, userId?: number) {
    const t = await this.get(id);
    if (t.status === 'draft') throw Errors.notFound('Tournament');
    const prizes = await query(pool, 'SELECT place, amount, awarded_user_id IS NOT NULL awarded FROM tournament_prizes WHERE tournament_id = ? ORDER BY place', [id]);
    let me = null;
    if (userId) {
      me = await queryOne(pool, 'SELECT id, status, final_place, eliminated_round, registered_at FROM tournament_participants WHERE tournament_id = ? AND user_id = ?', [id, userId]);
    }
    const winners = await query(
      pool,
      `SELECT tp.final_place place, COALESCE(up.display_name, b.name) name, COALESCE(up.avatar_url, b.avatar_url) avatar_url
       FROM tournament_participants tp LEFT JOIN user_profiles up ON up.user_id = tp.user_id LEFT JOIN bots b ON b.id = tp.bot_id
       WHERE tp.tournament_id = ? AND tp.final_place IS NOT NULL ORDER BY tp.final_place`,
      [id],
    );
    let nextMatch = null;
    if (userId && me) {
      nextMatch = await queryOne(
        pool,
        `SELECT tm.id, tm.round_number, tm.bracket_key, tm.status, tm.scheduled_at, tm.match_id FROM tournament_matches tm
         WHERE tm.tournament_id = ? AND tm.status IN ('pending','ready','in_progress') AND (tm.participant_a_id = ? OR tm.participant_b_id = ?)
         ORDER BY tm.round_number LIMIT 1`,
        [id, (me as { id: number }).id, (me as { id: number }).id],
      );
    }
    return { ...this.publicView(t, Boolean(me && (me as { status: string }).status !== 'withdrawn')), prizes, me, winners, nextMatch };
  },

  async participants(id: number, page = 1, pageSize = 50, admin = false) {
    const rows = await query(
      pool,
      `SELECT tp.id, tp.seed, tp.status, tp.final_place, tp.eliminated_round, tp.registered_at,
         COALESCE(up.display_name, b.name) name, COALESCE(up.avatar_url, b.avatar_url) avatar_url
         ${admin ? ', tp.is_bot, u.user_code' : ''}
       FROM tournament_participants tp LEFT JOIN user_profiles up ON up.user_id = tp.user_id LEFT JOIN users u ON u.id = tp.user_id
       LEFT JOIN bots b ON b.id = tp.bot_id WHERE tp.tournament_id = ? AND tp.status <> 'withdrawn' ORDER BY tp.id LIMIT ? OFFSET ?`,
      [id, pageSize, (page - 1) * pageSize],
    );
    return rows;
  },

  async bracket(id: number, admin = false) {
    const t = await this.get(id);
    const ms = await query<TMatchRow>(pool, 'SELECT * FROM tournament_matches WHERE tournament_id = ? ORDER BY round_number, is_third_place, position', [id]);
    const ids = [...new Set(ms.flatMap((m) => [m.participant_a_id, m.participant_b_id]).filter((x): x is number => x !== null))];
    const names = await participantDisplay(pool, ids, admin);
    const rounds = await query(pool, 'SELECT round_number, name, scheduled_at, status FROM tournament_rounds WHERE tournament_id = ? ORDER BY round_number', [id]);
    return {
      tournamentId: id,
      status: t.status,
      totalRounds: t.total_rounds,
      bracketSize: t.bracket_size,
      rounds: rounds.map((r) => ({
        ...r,
        matches: ms
          .filter((m) => m.round_number === (r as { round_number: number }).round_number)
          .map((m) => ({
            id: m.id, key: m.bracket_key, position: m.position, isThirdPlace: Boolean(m.is_third_place), status: m.status,
            scheduledAt: m.scheduled_at, matchId: m.match_id, winnerId: m.winner_participant_id,
            a: m.participant_a_id ? { id: m.participant_a_id, ...names.get(m.participant_a_id) } : null,
            b: m.participant_b_id ? { id: m.participant_b_id, ...names.get(m.participant_b_id) } : null,
          })),
      })),
    };
  },

  async register(id: number, userId: number) {
    if (await settings.get('platform.maintenance_mode')) throw new AppError('MAINTENANCE', 'Registration is paused during maintenance', 503);
    const result = await withTransaction(async (conn) => {
      const t = await queryOne<TournamentRow>(conn, 'SELECT * FROM tournaments WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [id]);
      if (!t) throw Errors.notFound('Tournament');
      const now = Date.now();
      if (t.status !== 'registration_open' || now < toMs(t.registration_opens_at) || now >= toMs(t.registration_closes_at)) {
        throw new AppError('REGISTRATION_CLOSED', 'Registration is not open for this tournament', 409);
      }
      if (t.participant_count >= t.max_participants) throw new AppError('TOURNAMENT_FULL', 'This tournament is full', 409);
      const existing = await queryOne<ParticipantRow>(conn, 'SELECT * FROM tournament_participants WHERE tournament_id = ? AND user_id = ?', [id, userId]);
      if (existing) {
        throw existing.status === 'withdrawn'
          ? new AppError('ALREADY_WITHDRAWN', 'You withdrew from this tournament and cannot re-register', 409)
          : new AppError('ALREADY_REGISTERED', 'You are already registered', 409);
      }
      const ins = await execute(conn, "INSERT INTO tournament_participants (tournament_id, user_id, is_bot, status) VALUES (?, ?, 0, 'registered')", [id, userId]);
      let txId: number | null = null;
      if (Number(t.entry_fee) > 0) {
        const tx = await wallet.debit(conn, {
          userId, type: 'tournament_entry', amount: Number(t.entry_fee), referenceType: 'tournament', referenceId: String(id),
          tournamentId: id, sink: SYS.tournamentPool, description: `Tournament entry · ${t.name}`, actor: { type: 'user', id: userId },
        });
        txId = tx.transactionId;
      }
      await execute(conn, 'UPDATE tournament_participants SET entry_transaction_id = ? WHERE id = ?', [txId, ins.insertId]);
      await execute(conn, 'UPDATE tournaments SET participant_count = participant_count + 1 WHERE id = ?', [id]);
      return { participantId: ins.insertId, tournament: t };
    });
    await invalidateLists();
    realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
    await notifications.send(userId, {
      type: 'tournament_registered', title: `You're in: ${result.tournament.name}`,
      body: `Starts ${new Date(result.tournament.starts_at).toUTCString()}. We'll notify you before your match.`,
      data: { tournamentId: id }, dedupeKey: `treg:${id}`,
    });
    return { participantId: result.participantId, registered: true };
  },

  async withdraw(id: number, userId: number) {
    await withTransaction(async (conn) => {
      const t = await queryOne<TournamentRow>(conn, 'SELECT * FROM tournaments WHERE id = ? FOR UPDATE', [id]);
      if (!t) throw Errors.notFound('Tournament');
      if (t.status !== 'registration_open') throw new AppError('WITHDRAW_CLOSED', 'You can only withdraw while registration is open', 409);
      const p = await queryOne<ParticipantRow>(conn, 'SELECT * FROM tournament_participants WHERE tournament_id = ? AND user_id = ? FOR UPDATE', [id, userId]);
      if (!p || p.status !== 'registered') throw new AppError('NOT_REGISTERED', 'You are not registered', 409);
      await execute(conn, "UPDATE tournament_participants SET status = 'withdrawn' WHERE id = ?", [p.id]);
      await execute(conn, 'UPDATE tournaments SET participant_count = participant_count - 1 WHERE id = ?', [id]);
      if (Number(t.entry_fee) > 0) {
        await wallet.credit(conn, {
          userId, type: 'tournament_refund', amount: Number(t.entry_fee), referenceType: 'tournament', referenceId: String(id),
          tournamentId: id, source: SYS.tournamentPool, description: `Refund · withdrew from ${t.name}`,
        });
      }
    });
    await invalidateLists();
    realtime.toUser(userId, ServerEvents.WalletUpdated, await wallet.get(pool, userId));
    return { withdrawn: true };
  },

  // ── Lifecycle (workers) ────────────────────────────────────────────────
  async openRegistration(id: number) {
    const r = await execute(
      pool,
      "UPDATE tournaments SET status = 'registration_open' WHERE id = ? AND status = 'scheduled' AND registration_opens_at <= UTC_TIMESTAMP(3) + INTERVAL 1 SECOND AND registration_closes_at > UTC_TIMESTAMP(3)",
      [id],
    );
    if (r.affectedRows) {
      await invalidateLists();
      logger.info({ tournamentId: id }, 'tournament registration opened');
    }
  },

  /** Closes registration, fills bots, builds the bracket and schedules every round. */
  async closeRegistration(id: number) {
    const outcome = await withTransaction(async (conn) => {
      const t = await queryOne<TournamentRow>(conn, 'SELECT * FROM tournaments WHERE id = ? FOR UPDATE', [id]);
      if (!t || !['scheduled', 'registration_open'].includes(t.status)) return { action: 'noop' as const };
      if (Date.now() + 1000 < toMs(t.registration_closes_at)) return { action: 'noop' as const }; // rescheduled later
      const humans = await query<ParticipantRow>(conn, "SELECT * FROM tournament_participants WHERE tournament_id = ? AND is_bot = 0 AND status = 'registered'", [id]);
      let target = humans.length;
      let added: BotRow[] = [];
      if (t.bot_fill_enabled) {
        const pow = nextPowerOfTwo(Math.max(humans.length, t.min_participants, 2));
        target = Math.max(t.min_participants, Math.min(pow, t.max_participants));
        const need = Math.max(0, target - humans.length);
        if (need > 0) {
          try {
            added = await bots.pick(need, { difficulty: t.bot_fill_difficulty }, conn);
          } catch {
            added = await bots.pick(Math.min(need, (await query(conn, "SELECT id FROM bots WHERE status='active' AND deleted_at IS NULL")).length), {}, conn).catch(() => []);
          }
          for (const b of added) {
            await execute(conn, "INSERT INTO tournament_participants (tournament_id, bot_id, is_bot, status) VALUES (?, ?, 1, 'registered')", [id, b.id]);
          }
        }
      }
      const all = await query<ParticipantRow>(conn, "SELECT * FROM tournament_participants WHERE tournament_id = ? AND status = 'registered'", [id]);
      // Bots never count as real registrations: a tournament needs at least one human to run.
      if (humans.length === 0 || all.length < Math.max(2, t.min_participants)) {
        await execute(conn, "UPDATE tournament_participants SET status = 'withdrawn' WHERE tournament_id = ? AND is_bot = 1", [id]);
        await execute(conn, "UPDATE tournaments SET status = 'cancelled', cancel_reason = 'Not enough participants' WHERE id = ?", [id]);
        return { action: 'cancel' as const, t };
      }
      const seeded = secureShuffle(all);
      const plan = generateBracket(seeded.map((p) => String(p.id)), { thirdPlace: Boolean(t.third_place_match) });
      for (let i = 0; i < seeded.length; i++) await execute(conn, "UPDATE tournament_participants SET seed = ?, status = 'active' WHERE id = ?", [i + 1, seeded[i].id]);

      const times = scheduleMatches(
        plan.matches.map((m) => ({ round: m.round, playable: !m.isBye })),
        new Date(t.starts_at),
        t.round_interval_minutes,
        t.max_matches_per_day,
      );
      const roundIds = new Map<number, number>();
      for (let r = 1; r <= plan.rounds; r++) {
        const first = plan.matches.findIndex((m) => m.round === r);
        const res = await execute(conn, 'INSERT INTO tournament_rounds (tournament_id, round_number, name, scheduled_at) VALUES (?,?,?,?)', [id, r, roundName(r, plan.rounds), times[first]]);
        roundIds.set(r, res.insertId);
      }
      const idByKey = new Map<string, number>();
      for (let i = 0; i < plan.matches.length; i++) {
        const m = plan.matches[i];
        const res = await execute(
          conn,
          `INSERT INTO tournament_matches (tournament_id, round_id, round_number, position, bracket_key, participant_a_id, participant_b_id,
             slot_a_resolved, slot_b_resolved, is_third_place, status, scheduled_at) VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?)`,
          [id, roundIds.get(m.round), m.round, m.position, m.key, m.slotA ? Number(m.slotA) : null, m.slotB ? Number(m.slotB) : null, m.round === 1 ? 1 : 0, m.round === 1 ? 1 : 0, m.isThirdPlace ? 1 : 0, times[i]],
        );
        idByKey.set(m.key, res.insertId);
      }
      for (const m of plan.matches) {
        if (!m.nextKey && !m.loserNextKey) continue;
        await execute(conn, 'UPDATE tournament_matches SET next_match_id = ?, next_slot = ?, loser_next_match_id = ?, loser_next_slot = ? WHERE id = ?', [
          m.nextKey ? idByKey.get(m.nextKey) : null, m.nextSlot, m.loserNextKey ? idByKey.get(m.loserNextKey) : null, m.loserNextSlot, idByKey.get(m.key),
        ]);
      }
      await execute(
        conn,
        "UPDATE tournaments SET status = 'registration_closed', participant_count = ?, bracket_size = ?, total_rounds = ?, current_round = 1 WHERE id = ?",
        [all.length, plan.size, plan.rounds, id],
      );
      // Round-1 byes and ready matches
      const r1 = await query<TMatchRow>(conn, 'SELECT * FROM tournament_matches WHERE tournament_id = ? AND round_number = 1 FOR UPDATE', [id]);
      for (const m of r1) await resolveMatchReadiness(conn, m);
      const waveTimes = [...new Set(times.map((d) => d.getTime()))];
      return { action: 'scheduled' as const, t, humans, waveTimes, bots: added.length };
    });

    await invalidateLists();
    if (outcome.action === 'cancel') {
      await this.refundAll(id, 'Not enough participants');
      return outcome;
    }
    if (outcome.action === 'scheduled') {
      for (const ts of outcome.waveTimes) {
        await enqueue('tournament.start-due-matches', { tournamentId: id }, { delayMs: ts - Date.now(), jobId: `tstart_${id}_${ts}`, durable: true });
      }
      for (const p of outcome.humans) {
        await notifications.send(p.user_id!, {
          type: 'tournament_schedule', title: `${outcome.t.name}: bracket is ready`,
          body: `Your first match starts around ${new Date(outcome.t.starts_at).toUTCString()}. Be online to check in!`,
          data: { tournamentId: id }, dedupeKey: `tsched:${id}`, push: true,
        });
      }
      logger.info({ tournamentId: id, humans: outcome.humans.length, bots: outcome.bots }, 'tournament bracket generated');
    }
    return outcome;
  },

  /** Starts every ready match whose scheduled time has arrived. Bot-vs-bot matches are resolved instantly. */
  async startDueMatches(id: number) {
    const t = await this.get(id);
    if (!['registration_closed', 'in_progress'].includes(t.status)) return { started: 0 };
    if (t.status === 'registration_closed' && Date.now() + 1000 >= toMs(t.starts_at)) {
      await execute(pool, "UPDATE tournaments SET status = 'in_progress' WHERE id = ? AND status = 'registration_closed'", [id]);
      await invalidateLists();
    }
    const due = await query<TMatchRow>(
      pool,
      "SELECT * FROM tournament_matches WHERE tournament_id = ? AND status = 'ready' AND scheduled_at <= UTC_TIMESTAMP(3) + INTERVAL 1 SECOND ORDER BY round_number, position",
      [id],
    );
    let started = 0;
    for (const m of due) {
      const claimed = await execute(pool, "UPDATE tournament_matches SET status = 'in_progress' WHERE id = ? AND status = 'ready'", [m.id]);
      if (!claimed.affectedRows) continue;
      try {
        await this.launchMatch(t, m);
        started++;
      } catch (err) {
        logger.error({ err, tournamentMatchId: m.id }, 'failed to launch tournament match');
        await execute(pool, "UPDATE tournament_matches SET status = 'ready' WHERE id = ? AND status = 'in_progress' AND match_id IS NULL", [m.id]);
      }
    }
    await execute(
      pool,
      `UPDATE tournament_rounds r SET status = 'in_progress', started_at = IFNULL(started_at, UTC_TIMESTAMP(3))
       WHERE r.tournament_id = ? AND r.status = 'pending' AND EXISTS (SELECT 1 FROM tournament_matches m WHERE m.round_id = r.id AND m.status IN ('in_progress','completed','walkover'))`,
      [id],
    );
    return { started };
  },

  async launchMatch(t: TournamentRow, m: TMatchRow) {
    const ps = await query<ParticipantRow & { winning_potency: number; playing_style: string; bot_name: string; bot_avatar: string | null }>(
      pool,
      'SELECT tp.*, b.* , tp.id id, b.name bot_name FROM tournament_participants tp LEFT JOIN bots b ON b.id = tp.bot_id WHERE tp.id IN (?)',
      [[m.participant_a_id, m.participant_b_id]],
    );
    const a = ps.find((p) => p.id === m.participant_a_id)!;
    const b = ps.find((p) => p.id === m.participant_b_id)!;
    if (a.is_bot && b.is_bot) {
      // Both seats are bots: play the full game server-side with fair crypto dice and the same rules.
      const rules = await settings.rules();
      const sim = simulateGame([botProfile(a as unknown as BotRow), botProfile(b as unknown as BotRow)], rollDice, rules);
      const winner = sim.state.winnerSeat === 0 ? a : b;
      const loser = winner === a ? b : a;
      await withTransaction(async (conn) => {
        await bots.recordResults(conn, [
          { botId: winner.bot_id!, won: true, captures: 0 },
          { botId: loser.bot_id!, won: false, captures: 0 },
        ]);
        await advance(conn, m.id, winner.id, loser.id, 'simulated');
      });
      await afterProgress(t.id);
      return;
    }
    const humans = [a, b].filter((p) => !p.is_bot).map((p) => ({ userId: p.user_id!, ticketId: null, tournamentParticipantId: p.id }));
    const botEntries = [a, b]
      .filter((p) => p.is_bot)
      .map((p) => ({ bot: { ...(p as unknown as BotRow), id: p.bot_id!, name: p.bot_name } as BotRow, tournamentParticipantId: p.id }));
    const rt = await matches.create({
      mode: 'tournament', categoryId: null, categoryName: t.name, tournamentMatchId: m.id, humans, bots: botEntries,
      entryFee: 0, rewards: [], startDelayMs: t.check_in_seconds * 1000, maxDurationSeconds: 1800,
    });
    await execute(pool, 'UPDATE tournament_matches SET match_id = ? WHERE id = ?', [rt.matchId, m.id]);
  },

  /** Called after a tournament game match is settled. */
  async onMatchResult(tournamentMatchId: number, rt: MatchRuntime) {
    const winnerSeat = rt.game.rankings[0];
    const winner = rt.seats[winnerSeat];
    const loser = rt.seats.find((s) => s.seat !== winnerSeat)!;
    let tid = 0;
    await withTransaction(async (conn) => {
      const m = await queryOne<TMatchRow>(conn, 'SELECT * FROM tournament_matches WHERE id = ? FOR UPDATE', [tournamentMatchId]);
      if (!m || m.status !== 'in_progress') return;
      tid = m.tournament_id;
      await advance(conn, m.id, winner.tournamentParticipantId, loser.tournamentParticipantId, rt.endReason ?? 'finished');
    });
    if (tid) await afterProgress(tid);
  },

  async finalize(id: number) {
    const done = await withTransaction(async (conn) => {
      const t = await queryOne<TournamentRow>(conn, 'SELECT * FROM tournaments WHERE id = ? FOR UPDATE', [id]);
      if (!t || t.status !== 'in_progress') return null;
      const finals = await query<TMatchRow>(conn, 'SELECT * FROM tournament_matches WHERE tournament_id = ? AND round_number = ? FOR UPDATE', [id, t.total_rounds]);
      if (finals.some((f) => !['completed', 'walkover', 'cancelled'].includes(f.status))) return null;
      const final = finals.find((f) => !f.is_third_place)!;
      const third = finals.find((f) => f.is_third_place);
      const places = new Map<number, number | null>([
        [1, final.winner_participant_id],
        [2, final.loser_participant_id],
        [3, third?.winner_participant_id ?? null],
      ]);
      const prizes = await query<RowDataPacket & { id: number; place: number; amount: number }>(conn, 'SELECT * FROM tournament_prizes WHERE tournament_id = ? ORDER BY place', [id]);
      const paid: { userId: number; place: number; amount: number }[] = [];
      for (const [place, pid] of places) {
        if (!pid) continue;
        await execute(conn, 'UPDATE tournament_participants SET final_place = ?, status = IF(? = 1, \'winner\', status) WHERE id = ?', [place, place, pid]);
        const prize = prizes.find((p) => p.place === place);
        const p = await queryOne<ParticipantRow>(conn, 'SELECT * FROM tournament_participants WHERE id = ?', [pid]);
        if (!prize || !p) continue;
        let txId: number | null = null;
        if (!p.is_bot && Number(prize.amount) > 0) {
          const tx = await wallet.credit(conn, {
            userId: p.user_id!, type: 'tournament_prize', amount: Number(prize.amount), referenceType: 'tournament_place', referenceId: `${id}:${place}`,
            tournamentId: id, source: SYS.tournamentPool, description: `${t.name} · place #${place}`,
          });
          txId = tx.transactionId;
          paid.push({ userId: p.user_id!, place, amount: Number(prize.amount) });
        }
        await execute(conn, 'UPDATE tournament_prizes SET awarded_participant_id = ?, awarded_user_id = ?, transaction_id = ?, awarded_at = UTC_TIMESTAMP(3) WHERE id = ?', [
          pid, p.is_bot ? null : p.user_id, txId, prize.id,
        ]);
        if (!p.is_bot && place === 1) await execute(conn, 'UPDATE user_profiles SET tournaments_won = tournaments_won + 1 WHERE user_id = ?', [p.user_id]);
      }
      await execute(
        conn,
        "UPDATE user_profiles up JOIN tournament_participants tp ON tp.user_id = up.user_id SET up.tournaments_played = up.tournaments_played + 1 WHERE tp.tournament_id = ? AND tp.is_bot = 0 AND tp.status <> 'withdrawn'",
        [id],
      );
      await execute(conn, "UPDATE tournaments SET status = 'completed', ends_at = UTC_TIMESTAMP(3) WHERE id = ?", [id]);
      await execute(conn, "UPDATE tournament_rounds SET status = 'completed', completed_at = IFNULL(completed_at, UTC_TIMESTAMP(3)) WHERE tournament_id = ?", [id]);
      const humans = await query<ParticipantRow>(conn, "SELECT user_id FROM tournament_participants WHERE tournament_id = ? AND is_bot = 0 AND status <> 'withdrawn'", [id]);
      return { t, paid, humans };
    });
    if (!done) return null;
    await invalidateLists();
    for (const p of done.paid) {
      realtime.toUser(p.userId, ServerEvents.WalletUpdated, await wallet.get(pool, p.userId));
    }
    for (const h of done.humans) {
      const prize = done.paid.find((p) => p.userId === h.user_id);
      await notifications.send(h.user_id!, {
        type: 'tournament_result', title: `${done.t.name} has finished`,
        body: prize ? `You placed #${prize.place} and won ${prize.amount} points!` : 'See the final bracket and winners.',
        data: { tournamentId: id }, dedupeKey: `tdone:${id}`, push: true,
      });
    }
    logger.info({ tournamentId: id }, 'tournament finalized');
    return done.paid;
  },

  async cancel(id: number, reason: string) {
    const live = await withTransaction(async (conn) => {
      const t = await queryOne<TournamentRow>(conn, 'SELECT * FROM tournaments WHERE id = ? FOR UPDATE', [id]);
      if (!t) throw Errors.notFound('Tournament');
      if (t.status === 'completed') throw Errors.conflict('TOURNAMENT_COMPLETED', 'A completed tournament cannot be cancelled');
      await execute(conn, "UPDATE tournaments SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [reason.slice(0, 255), id]);
      await execute(conn, "UPDATE tournament_matches SET status = 'cancelled' WHERE tournament_id = ? AND status IN ('pending','ready')", [id]);
      return query<TMatchRow>(conn, "SELECT * FROM tournament_matches WHERE tournament_id = ? AND status = 'in_progress' AND match_id IS NOT NULL", [id]);
    });
    for (const m of live) {
      await runtime.terminate(m.match_id!, 'cancelled').catch(() => undefined);
      await execute(pool, "UPDATE matches SET status = 'cancelled', end_reason = 'tournament_cancelled', settlement_status = 'refunded', ended_at = UTC_TIMESTAMP(3) WHERE id = ? AND settlement_status = 'pending'", [m.match_id]);
      await execute(pool, "UPDATE tournament_matches SET status = 'cancelled' WHERE id = ?", [m.id]);
      realtime.toMatch(m.match_id!, ServerEvents.MatchCancelled, { reason: 'Tournament cancelled' });
      const rt = await runtime.get(m.match_id!);
      if (rt) await runtime.clearUserPointers(rt);
    }
    await invalidateLists();
    return this.refundAll(id, reason);
  },

  /** Refunds the entry of every human participant who has not been refunded (idempotent per user). */
  async refundAll(id: number, reason: string) {
    const t = await this.get(id);
    const ps = await query<ParticipantRow>(pool, "SELECT * FROM tournament_participants WHERE tournament_id = ? AND is_bot = 0 AND status NOT IN ('withdrawn','refunded')", [id]);
    let refunded = 0;
    for (const p of ps) {
      await withTransaction(async (conn) => {
        if (Number(t.entry_fee) > 0) {
          await wallet.credit(conn, {
            userId: p.user_id!, type: 'tournament_refund', amount: Number(t.entry_fee), referenceType: 'tournament', referenceId: String(id),
            tournamentId: id, source: SYS.tournamentPool, description: `Refund · ${t.name} cancelled`,
          });
        }
        await execute(conn, "UPDATE tournament_participants SET status = 'refunded' WHERE id = ?", [p.id]);
      });
      refunded++;
      realtime.toUser(p.user_id!, ServerEvents.WalletUpdated, await wallet.get(pool, p.user_id!));
      await notifications.send(p.user_id!, {
        type: 'tournament_announcement', title: `${t.name} was cancelled`,
        body: Number(t.entry_fee) > 0 ? `Your ${t.entry_fee} entry points were refunded. Reason: ${reason}` : `Reason: ${reason}`,
        data: { tournamentId: id }, dedupeKey: `tcancel:${id}`, push: true,
      });
    }
    return { refunded };
  },

  /** Recovery: re-drive anything stuck (missed jobs, lost results). */
  async sweep() {
    const now = 'UTC_TIMESTAMP(3)';
    const toOpen = await query<TournamentRow>(pool, `SELECT id FROM tournaments WHERE status = 'scheduled' AND registration_opens_at <= ${now} AND deleted_at IS NULL`);
    for (const t of toOpen) await this.openRegistration(t.id);
    const toClose = await query<TournamentRow>(pool, `SELECT id FROM tournaments WHERE status IN ('scheduled','registration_open') AND registration_closes_at <= ${now} AND deleted_at IS NULL`);
    for (const t of toClose) await this.closeRegistration(t.id);
    const due = await query<RowDataPacket & { tournament_id: number }>(
      pool,
      `SELECT DISTINCT tournament_id FROM tournament_matches WHERE status = 'ready' AND scheduled_at <= ${now}`,
    );
    for (const d of due) await this.startDueMatches(d.tournament_id);
    // Tournament games that finished but whose result never reached the bracket.
    const lost = await query<RowDataPacket & { tm_id: number; match_id: string }>(
      pool,
      `SELECT tm.id tm_id, m.id match_id FROM tournament_matches tm JOIN matches m ON m.id = tm.match_id
       WHERE tm.status = 'in_progress' AND m.settlement_status = 'settled'`,
    );
    for (const l of lost) {
      const rt = await runtime.get(l.match_id);
      if (rt) await this.onMatchResult(l.tm_id, rt);
    }
    const finishing = await query<TournamentRow>(pool, "SELECT id FROM tournaments WHERE status = 'in_progress'");
    for (const t of finishing) await this.finalize(t.id);
    return { opened: toOpen.length, closed: toClose.length, due: due.length, recovered: lost.length };
  },
};

/** Marks a match ready / walkover once both slots are resolved. Recurses through walkovers. */
async function resolveMatchReadiness(conn: PoolConnection, m: TMatchRow) {
  if (m.status !== 'pending' || !m.slot_a_resolved || !m.slot_b_resolved) return;
  const a = m.participant_a_id;
  const b = m.participant_b_id;
  if (a && b) {
    await execute(conn, "UPDATE tournament_matches SET status = 'ready' WHERE id = ?", [m.id]);
    return;
  }
  // Bye / walkover: the present participant (if any) advances without playing.
  await advance(conn, m.id, a ?? b ?? null, null, a || b ? 'bye' : 'empty', 'walkover');
}

/** Records a result and pushes winner/loser into the next matches (all inside the caller's transaction). */
async function advance(conn: PoolConnection, tmId: number, winnerId: number | null, loserId: number | null, reason: string, status: 'completed' | 'walkover' = 'completed') {
  const m = await queryOne<TMatchRow>(conn, 'SELECT * FROM tournament_matches WHERE id = ? FOR UPDATE', [tmId]);
  if (!m || ['completed', 'walkover', 'cancelled'].includes(m.status)) return;
  await execute(
    conn,
    'UPDATE tournament_matches SET status = ?, winner_participant_id = ?, loser_participant_id = ?, result_reason = ?, completed_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [status, winnerId, loserId, reason.slice(0, 32), tmId],
  );
  if (loserId && !m.loser_next_match_id) {
    await execute(conn, "UPDATE tournament_participants SET status = 'eliminated', eliminated_round = ? WHERE id = ?", [m.round_number, loserId]);
  }
  const feed = async (nextId: number | null, slot: 'A' | 'B' | null, pid: number | null) => {
    if (!nextId || !slot) return;
    await execute(conn, `UPDATE tournament_matches SET participant_${slot.toLowerCase()}_id = ?, slot_${slot.toLowerCase()}_resolved = 1 WHERE id = ?`, [pid, nextId]);
    const next = await queryOne<TMatchRow>(conn, 'SELECT * FROM tournament_matches WHERE id = ? FOR UPDATE', [nextId]);
    if (next) await resolveMatchReadiness(conn, next);
  };
  await feed(m.next_match_id, m.next_slot, winnerId);
  await feed(m.loser_next_match_id, m.loser_next_slot, loserId);
  await execute(conn, 'UPDATE tournaments SET current_round = GREATEST(IFNULL(current_round, 1), ?) WHERE id = ?', [m.round_number, m.tournament_id]);
}

/** After any result: start matches that became ready and finalize if the bracket is complete. */
async function afterProgress(tournamentId: number) {
  await execute(
    pool,
    `UPDATE tournament_rounds r SET status = 'completed', completed_at = UTC_TIMESTAMP(3) WHERE r.tournament_id = ? AND r.status <> 'completed'
     AND NOT EXISTS (SELECT 1 FROM tournament_matches m WHERE m.round_id = r.id AND m.status NOT IN ('completed','walkover','cancelled'))`,
    [tournamentId],
  );
  const ready = await queryOne<RowDataPacket & { n: number }>(
    pool,
    "SELECT COUNT(*) n FROM tournament_matches WHERE tournament_id = ? AND status = 'ready' AND scheduled_at <= UTC_TIMESTAMP(3)",
    [tournamentId],
  );
  if (Number(ready?.n ?? 0) > 0) {
    await enqueue('tournament.start-due-matches', { tournamentId }, { jobId: `tstart_${tournamentId}_now_${Date.now()}` });
  }
  await tournaments.finalize(tournamentId);
  await redis.del(keys.tournamentsList());
}

setTournamentResultHandler((tmId, rt) => tournaments.onMatchResult(tmId, rt));
