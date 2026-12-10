/**
 * End-to-end test against running API (4000), socket server (4100) and worker processes.
 *   npx tsx test/e2e/e2e.ts
 * Uses the dev database; creates throwaway guest users, categories and tournaments.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SignJWT, exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';
import { io, type Socket } from 'socket.io-client';
import { getLegalMoves, type PublicGameState, type GameState } from '@ludo/engine';
import { execute, pool, query, queryOne, closePool } from '../../src/database/pool';
import { wallet } from '../../src/wallet/wallet.service';
import { tournaments } from '../../src/tournaments/tournament.service';
import { redis } from '../../src/redis/client';
import { auth } from '../../src/services/auth.service';
import { closeQueues } from '../../src/queues/queues';

const API = 'http://localhost:4000/api/v1';
const WS = 'http://localhost:4100';
let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  ✗ ${name}`, detail ?? '');
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 20000, every = 150): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as T;
    await sleep(every);
  }
  return null;
}

async function api(method: string, path: string, opts: { body?: unknown; token?: string; idem?: string } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.idem ? { 'idempotency-key': opts.idem } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* csv etc */
  }
  return { status: res.status, body, headers: res.headers };
}

const idem = () => `k_${randomUUID()}`;

/** Test players are created in-process so the suite stays under the per-IP guest sign-up limit (10/min). */
async function guest(tag: string) {
  const r = { body: await auth.guest(`e2e-${tag}-${randomUUID()}`, { ip: '127.0.0.1', userAgent: 'e2e' }) };
  const me = await api('GET', '/me', { token: r.body.accessToken });
  return { token: r.body.accessToken as string, refresh: r.body.refreshToken as string, id: me.body.id as number, me: me.body };
}

class Client {
  socket: Socket;
  events: { event: string; data: any }[] = [];
  game: PublicGameState | null = null;
  matchId: string | null = null;
  mySeat: number | null = null;
  busy = false;
  autoplay = false;
  completed: any = null;
  constructor(public token: string, public name: string) {
    this.socket = io(WS, { auth: { token }, transports: ['websocket'], reconnection: false });
    this.socket.onAny((event, env) => {
      this.events.push({ event, data: env?.data });
      if (event === 'match:created' || event === 'match:started') {
        this.matchId = env.data.matchId;
        if (env.data.mySeat !== undefined && env.data.mySeat !== null) this.mySeat = env.data.mySeat;
        this.game = env.data.game;
        void this.tick();
      }
      if (event === 'game:events') {
        this.game = env.data.game;
        void this.tick();
      }
      if (event === 'match:completed') this.completed = env.data;
    });
  }
  ready() {
    return waitFor(() => this.events.some((e) => e.event === 'auth:success'), 5000);
  }
  emit(event: string, data: Record<string, unknown>, actionId = randomUUID()): Promise<any> {
    // Ack timeout: an emit in flight when the connection drops never gets an ack (like the real client's 8 s timeout).
    return new Promise((resolve) =>
      this.socket.timeout(5000).emit(event, { v: 1, actionId, data }, (err: Error | null, ack: any) => resolve(err ? { ok: false, error: { code: 'TIMEOUT', message: 'ack timeout' } } : ack)),
    );
  }
  async join(matchId: string) {
    this.matchId = matchId;
    const r = await this.emit('match:join', { matchId });
    if (r.ok && r.data) {
      this.mySeat = r.data.mySeat;
      this.game = r.data.game;
    }
    return r;
  }
  /** Plays our turns automatically: roll, then move the first legal token. */
  async tick() {
    if (!this.autoplay || this.busy || !this.game || this.mySeat === null || !this.matchId) return;
    if (this.game.phase === 'finished' || this.game.currentSeat !== this.mySeat) return;
    this.busy = true;
    try {
      if (this.game.phase === 'awaiting_roll') {
        await this.emit('dice:roll', { matchId: this.matchId, stateVersion: this.game.version });
      } else if (this.game.phase === 'awaiting_move') {
        const st = { ...this.game, consecutiveSixes: 0, players: this.game.players.map((p) => ({ ...p, hasCaptured: false })) } as unknown as GameState;
        const moves = getLegalMoves(st, this.mySeat);
        if (moves.length) await this.emit('token:move', { matchId: this.matchId, stateVersion: this.game.version, tokenIndex: moves[0].tokenIndex });
      }
    } finally {
      this.busy = false;
    }
    setTimeout(() => void this.tick(), 5);
  }
  close() {
    this.socket.close();
  }
}

/**
 * Local stand-in for Google's signing keys. The API under test must run with
 *   GOOGLE_CLIENT_ID=e2e-client.apps.googleusercontent.com GOOGLE_JWKS_URL=http://127.0.0.1:4998/jwks
 * (production refuses a non-Google JWKS URL). The key is kept in the temp dir so the API's JWKS cache stays valid between runs.
 */
const E2E_AUD = 'e2e-client.apps.googleusercontent.com';
async function googleStub() {
  const keyFile = path.join(tmpdir(), 'ludo-e2e-google-key.json');
  let pair: { priv: JWK; pub: JWK };
  try {
    pair = JSON.parse(await readFile(keyFile, 'utf8'));
  } catch {
    const k = await generateKeyPair('RS256', { extractable: true });
    pair = { priv: await exportJWK(k.privateKey), pub: { ...(await exportJWK(k.publicKey)), kid: 'e2e-key', alg: 'RS256', use: 'sig' } };
    await writeFile(keyFile, JSON.stringify(pair));
  }
  const priv = await importJWK(pair.priv, 'RS256');
  const other = (await generateKeyPair('RS256')).privateKey;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: [pair.pub] }));
  });
  await new Promise<void>((r) => server.listen(4998, '127.0.0.1', () => r()));
  return {
    sign: (claims: Record<string, unknown>, o: { aud?: string; exp?: number; forge?: boolean } = {}) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'e2e-key' })
        .setIssuer('https://accounts.google.com')
        .setAudience(o.aud ?? E2E_AUD)
        .setIssuedAt()
        .setExpirationTime(o.exp ?? Math.floor(Date.now() / 1000) + 3600)
        .sign(o.forge ? other : priv),
    close: () => server.close(),
  };
}

async function adminLogin() {
  const hash = await bcrypt.hash('E2e-admin-pass-123', 10);
  await execute(pool, "UPDATE admin_users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE email = 'admin@ludo.local'", [hash]);
  const r = await api('POST', '/admin/auth/login', { body: { email: 'admin@ludo.local', password: 'E2e-admin-pass-123' } });
  return r.body.token as string;
}

async function main() {
  console.log('\n▶ Health & config');
  check('API ready', (await fetch('http://localhost:4000/ready')).status === 200);
  const cfg = await api('GET', '/config/public');
  check('public config exposes rules + quick chat', cfg.body.rules?.tokensPerPlayer === 4 && cfg.body.quickChat?.gg);

  const admin = await adminLogin();
  check('admin login', Boolean(admin));
  const setS = (key: string, value: unknown) => api('PUT', `/admin/settings/${key}`, { token: admin, body: { value, reason: 'e2e speed-up' } });
  await setS('game.bot_move_delay_ms', [120, 200]);
  await setS('game.animation', { diceRollMs: 300, tokenStepMs: 40, confetti: true, reducedEffectsOnLowEnd: true });
  await setS('game.match_start_delay_seconds', 2);
  await setS('wallet.signup_bonus', 500);
  const bad = await setS('game.turn_timeout_seconds', 1);
  check('settings validation rejects out-of-range value', bad.status === 422);

  console.log('\n▶ Auth: Google sign-in, refresh rotation, reuse detection, guest linking');
  const google = await googleStub();
  const gsub = `g-${Date.now()}`;
  const gmail = `asha_${Date.now()}@gmail.test`;
  const gclaims = { sub: gsub, email: gmail, email_verified: true, name: 'Asha Rao', given_name: 'Asha', picture: 'https://lh3.googleusercontent.com/a/e2e' };
  const s1 = await api('POST', '/auth/google', { body: { credential: await google.sign(gclaims) } });
  check('first Google sign-in creates the player', s1.status === 200 && s1.body.isNew === true && s1.body.accessToken, s1.body);
  const s2 = await api('POST', '/auth/google', { body: { credential: await google.sign(gclaims) } });
  const meA = await api('GET', '/me', { token: s1.body.accessToken });
  const meB = await api('GET', '/me', { token: s2.body.accessToken });
  check('second sign-in returns the same player', s2.body.isNew === false && meA.body.id === meB.body.id);
  check('profile comes from Google (name, photo, verified email, bonus)', meA.body.displayName === 'Asha Rao' && meA.body.avatarUrl?.startsWith('https://lh3.') && meA.body.email === gmail && meA.body.googleLinked && meA.body.wallet.available === 500, meA.body);
  // Later sections were written around 200-point starting balances; the sign-up bonus is admin-configurable.
  await setS('wallet.signup_bonus', 200);
  const wrongAud = await api('POST', '/auth/google', { body: { credential: await google.sign(gclaims, { aud: 'someone-elses-client.apps.googleusercontent.com' }) } });
  check('token for another app (audience) rejected', wrongAud.status === 401);
  const unverified = await api('POST', '/auth/google', { body: { credential: await google.sign({ ...gclaims, sub: `${gsub}-u`, email: `u${gmail}`, email_verified: false }) } });
  check('unverified Google email rejected', unverified.status === 403);
  const expired = await api('POST', '/auth/google', { body: { credential: await google.sign(gclaims, { exp: Math.floor(Date.now() / 1000) - 3600 }) } });
  check('expired token rejected', expired.status === 401);
  const forged = await api('POST', '/auth/google', { body: { credential: await google.sign(gclaims, { forge: true }) } });
  check('token signed by a different key rejected', forged.status === 401);
  const ref1 = await api('POST', '/auth/refresh', { body: { refreshToken: s2.body.refreshToken } });
  check('refresh rotates tokens', ref1.status === 200 && ref1.body.refreshToken !== s2.body.refreshToken);
  const reuse = await api('POST', '/auth/refresh', { body: { refreshToken: s2.body.refreshToken } });
  check('re-used refresh token rejected', reuse.status === 401);
  const afterReuse = await api('POST', '/auth/refresh', { body: { refreshToken: ref1.body.refreshToken } });
  check('reuse revokes the whole token family', afterReuse.status === 401);
  const httpGuest = await api('POST', '/auth/guest', { body: { deviceId: `e2e-http-${randomUUID()}` } });
  check('guest sign-up is no longer offered', httpGuest.status === 404, httpGuest.status);
  check('public config has no guest mode', !('guestModeEnabled' in cfg.body));
  const lg = await guest('link');
  const lclaims = { sub: `${gsub}-link`, email: `link_${gmail}`, email_verified: true, name: 'Ravi Link', given_name: 'Ravi' };
  const link = await api('POST', '/auth/google/link', { token: lg.token, body: { credential: await google.sign(lclaims) } });
  const linkedMe = await api('GET', '/me', { token: lg.token });
  check('guest links Google and keeps points', link.status === 200 && !linkedMe.body.isGuest && linkedMe.body.googleLinked && linkedMe.body.wallet.available === 200 && linkedMe.body.displayName === 'Ravi Link', linkedMe.body);
  const viaGoogle = await api('POST', '/auth/google', { body: { credential: await google.sign(lclaims) } });
  check('linked account signs in with Google afterwards', (await api('GET', '/me', { token: viaGoogle.body.accessToken })).body.id === lg.id);
  const lg2 = await guest('link2');
  const dupLink = await api('POST', '/auth/google/link', { token: lg2.token, body: { credential: await google.sign(gclaims) } });
  check('cannot link a Google account that already has a player', dupLink.status === 409 && dupLink.body.error.code === 'GOOGLE_ACCOUNT_IN_USE');
  google.close();

  console.log('\n▶ Wallet idempotency & concurrency');
  const g1 = await guest('g1');
  const k = idem();
  const c1 = await api('POST', '/rewards/daily/claim', { token: g1.token, idem: k });
  const c2 = await api('POST', '/rewards/daily/claim', { token: g1.token, idem: k });
  check('daily claim succeeds', c1.status === 200 && c1.body.amount > 0, c1.body);
  check('same Idempotency-Key replays the stored result', c2.status === 200 && c2.headers.get('idempotent-replayed') === 'true' && c2.body.amount === c1.body.amount);
  const c3 = await api('POST', '/rewards/daily/claim', { token: g1.token, idem: idem() });
  check('second claim same day rejected', c3.status === 409 && c3.body.error.code === 'ALREADY_CLAIMED');
  const noKey = await api('POST', '/rewards/daily/claim', { token: g1.token });
  check('critical endpoint requires Idempotency-Key', noKey.status === 400);

  const before = (await api('GET', '/me/wallet', { token: g1.token })).body;
  const joins = await Promise.all(Array.from({ length: 10 }, () => api('POST', '/matchmaking/join', { token: g1.token, idem: idem(), body: { categoryId: 1 } })));
  const ok = joins.filter((j) => j.status === 201).length;
  const after = (await api('GET', '/me/wallet', { token: g1.token })).body;
  check('10 concurrent joins → exactly one ticket', ok === 1, joins.map((j) => j.status));
  check('exactly one entry fee reserved', after.reserved === 10 && after.available === before.available - 10, { before, after });
  const cancel = await api('POST', '/matchmaking/cancel', { token: g1.token, idem: idem() });
  const afterCancel = (await api('GET', '/me/wallet', { token: g1.token })).body;
  check('cancel releases the hold', cancel.status === 200 && afterCancel.reserved === 0 && afterCancel.available === before.available, afterCancel);

  console.log('\n▶ Classic 2-player match: human vs human, full game over sockets');
  const g2 = await guest('g2');
  const A = new Client(g1.token, 'A');
  const B = new Client(g2.token, 'B');
  await Promise.all([A.ready(), B.ready()]);
  const wA0 = (await api('GET', '/me/wallet', { token: g1.token })).body;
  const wB0 = (await api('GET', '/me/wallet', { token: g2.token })).body;
  await api('POST', '/matchmaking/join', { token: g1.token, idem: idem(), body: { categoryId: 1 } });
  await api('POST', '/matchmaking/join', { token: g2.token, idem: idem(), body: { categoryId: 1 } });
  const created = await waitFor(() => A.matchId && B.matchId, 8000);
  check('match:created pushed to both players', created && A.matchId === B.matchId);
  const matchId = A.matchId!;
  const jA = await A.join(matchId);
  await B.join(matchId);
  check('join returns authoritative snapshot', jA.ok && jA.data.seats.length === 2 && jA.data.game.phase === 'awaiting_roll');
  await Promise.all([A.emit('match:ready', { matchId }), B.emit('match:ready', { matchId })]);
  await waitFor(() => A.events.some((e) => e.event === 'match:started'), 6000);
  check('match starts when everyone is ready', A.events.some((e) => e.event === 'match:started'));

  // Rule enforcement before autoplay
  const current = A.game!.currentSeat;
  const idle = current === A.mySeat ? B : A;
  const actor = current === A.mySeat ? A : B;
  const oot = await idle.emit('dice:roll', { matchId, stateVersion: idle.game!.version });
  check('rolling out of turn is rejected', !oot.ok && oot.error.code === 'NOT_YOUR_TURN', oot);
  const stale = await actor.emit('dice:roll', { matchId, stateVersion: actor.game!.version + 5 });
  check('stale state version is rejected', !stale.ok && stale.error.code === 'STALE_STATE', stale);
  const fixedId = randomUUID();
  const r1 = await actor.emit('dice:roll', { matchId, stateVersion: actor.game!.version }, fixedId);
  const r2 = await actor.emit('dice:roll', { matchId, stateVersion: actor.game!.version }, fixedId);
  check('dice comes from server (1–6)', r1.ok && r1.data.value >= 1 && r1.data.value <= 6, r1);
  check('replayed actionId is not applied twice', r2.ok && r2.data?.duplicate === true, r2);

  A.autoplay = true;
  B.autoplay = true;
  void A.tick();
  void B.tick();
  // mid-game disconnect / reconnect
  await sleep(1500);
  B.socket.disconnect();
  const discSeen = await waitFor(() => A.events.some((e) => e.event === 'player:disconnected'), 4000);
  check('opponent sees player:disconnected', discSeen);
  B.socket.connect();
  const back = await waitFor(() => A.events.some((e) => e.event === 'player:reconnected'), 6000);
  check('opponent sees player:reconnected', back);
  const resync = await B.emit('match:reconnect', { matchId, lastVersion: 0 });
  check('reconnect returns latest authoritative state', resync.ok && resync.data.stateVersion >= (A.game?.version ?? 0) - 2, resync.data?.stateVersion);
  if (resync.ok) B.game = resync.data.game;
  void B.tick();

  const done = await waitFor(() => A.completed && B.completed, 120000, 250);
  check('match completes with a winner', done && A.completed.winnerSeat !== undefined, A.completed);
  await sleep(400);
  const wA1 = (await api('GET', '/me/wallet', { token: g1.token })).body;
  const wB1 = (await api('GET', '/me/wallet', { token: g2.token })).body;
  const winnerIsA = A.completed?.winnerSeat === A.mySeat;
  const [w0, w1, l0, l1] = winnerIsA ? [wA0, wA1, wB0, wB1] : [wB0, wB1, wA0, wA1];
  check('winner receives reward (pool − 10% commission = 18 → net +8)', w1.available - w0.available === 8 && w1.reserved === 0, { w0, w1 });
  check('loser pays entry (−10) and nothing stays reserved', l1.available - l0.available === -10 && l1.reserved === 0, { l0, l1 });
  const m = await queryOne<any>(pool, 'SELECT status, settlement_status, winner_user_id FROM matches WHERE id = ?', [matchId]);
  check('match row settled in MySQL', m.status === 'completed' && m.settlement_status === 'settled');
  const evCount = await queryOne<any>(pool, 'SELECT COUNT(*) n, COUNT(DISTINCT state_version) v FROM match_events WHERE match_id = ?', [matchId]);
  check('every accepted action is in the audit log', evCount.n > 20 && evCount.v > 10, evCount);
  const commission = await queryOne<any>(pool, "SELECT amount FROM wallet_transactions WHERE type = 'match_commission' AND reference_id = ?", [matchId]);
  check('platform commission recorded (2)', commission?.amount === 2, commission);
  const hist = await api('GET', '/me/matches', { token: g1.token });
  check('match appears in history', hist.body.items.some((x: any) => x.id === matchId));
  A.close();
  B.close();

  console.log('\n▶ Matchmaking timeout → bot seat filling');
  const cat = await api('POST', '/admin/categories', {
    token: admin,
    body: { mode: 'classic', name: `E2E quick ${Date.now()}`, entryFee: 25, playerCount: 2, matchmakingTimeoutSeconds: 5, botFillEnabled: true, commissionPercent: 10 },
  });
  check('admin creates category (winner reward auto-computed)', cat.status === 201);
  const g3 = await guest('g3');
  const C = new Client(g3.token, 'C');
  await C.ready();
  const t0 = Date.now();
  await api('POST', '/matchmaking/join', { token: g3.token, idem: idem(), body: { categoryId: cat.body.id } });
  await waitFor(() => C.matchId, 15000);
  check('bot fills the empty seat after the timeout', C.matchId && Date.now() - t0 >= 4500, Date.now() - t0);
  const snap = await C.join(C.matchId!);
  const filled = await queryOne<any>(pool, 'SELECT SUM(is_bot) n FROM match_players WHERE match_id = ?', [C.matchId]);
  check('one seat is filled by a computer opponent (server side)', Number(filled.n) === 1);
  const seatKeys = snap.ok ? [...new Set(snap.data.seats.flatMap((x: any) => Object.keys(x)))].sort().join(',') : '';
  check('players see identical seats: no ids, no opponent type', seatKeys === 'avatarUrl,color,connected,displayName,missedTurns,seat', seatKeys);
  check('snapshot carries the missed-turn limit', snap.ok && snap.data.maxMissedTurns === 3);
  const mmStatus = await api('GET', '/matchmaking/status', { token: g3.token });
  check('matchmaking status does not mention seat filling', !('botFill' in mmStatus.body));
  C.autoplay = true; // the human may hold the first turn
  await C.emit('match:ready', { matchId: C.matchId! });
  void C.tick();
  const botActed = await waitFor(() => C.events.some((e) => e.event === 'game:events' && e.data.events.some((x: any) => x.type === 'dice_rolled' && x.seat !== C.mySeat)), 15000);
  check('bot acts on its own turns (server-side)', botActed);
  await C.emit('match:leave', { matchId: C.matchId! });
  await waitFor(() => C.completed, 8000);
  check('leaving forfeits; bot is declared winner', C.completed && C.completed.winnerSeat !== C.mySeat, C.completed);
  const botMatch = await queryOne<any>(pool, 'SELECT winner_bot_id, settlement_status FROM matches WHERE id = ?', [C.matchId]);
  check('bot win settled, entry kept by house', botMatch.winner_bot_id && botMatch.settlement_status === 'settled');
  C.close();

  console.log('\n▶ Practice match (free, pays nothing)');
  const g4 = await guest('g4');
  const D = new Client(g4.token, 'D');
  await D.ready();
  const practiceList = (await api('GET', '/categories?mode=practice')).body.items;
  check('practice tables are all free with no prize', practiceList.length > 0 && practiceList.every((c: any) => c.mode === 'practice' && c.entryFee === 0 && c.prizePool === 0), practiceList[0]);
  check('table payloads carry no seat-filling fields', practiceList.every((c: any) => !('botFillEnabled' in c) && !('botDifficulty' in c)));
  const practice = practiceList.find((c: any) => c.playerCount === 4);
  const bm = await api('POST', '/matches/practice', { token: g4.token, idem: idem(), body: { categoryId: practice.id } });
  check('practice match created instantly (4 players)', bm.status === 201 && bm.body.matchId);
  await waitFor(() => D.matchId, 4000);
  const ds = await D.join(bm.body.matchId);
  check('opponents have names and avatars like any player', ds.ok && ds.data.seats.filter((s: any) => s.seat !== ds.data.mySeat && s.displayName && s.avatarUrl).length === 3, ds.data?.seats);
  const robotish = await queryOne<any>(pool, "SELECT COUNT(*) n FROM bots WHERE avatar_url LIKE '/avatars/bot-%' OR name IN ('Bholu Bot','Captain Six','Vector Vik')");
  check('seeded computer opponents use ordinary names and the player avatar set', Number(robotish.n) === 0, robotish);
  check('practice match reported as "practice", free', ds.ok && ds.data.mode === 'practice' && ds.data.entryFee === 0 && ds.data.prizePool === 0);
  D.autoplay = true;
  await D.emit('match:ready', { matchId: bm.body.matchId });
  const bots3 = await waitFor(() => new Set(D.events.filter((e) => e.event === 'dice:result').map((e) => e.data.seat)).size >= 3, 30000);
  check('multiple bots take turns', bots3);
  const dw0 = (await api('GET', '/me/wallet', { token: g4.token })).body;
  const dp0 = await queryOne<any>(pool, 'SELECT total_matches FROM user_profiles WHERE user_id = ?', [g4.id]);
  await D.emit('match:leave', { matchId: bm.body.matchId });
  await waitFor(() => D.completed, 8000);
  await sleep(300);
  const dw1 = (await api('GET', '/me/wallet', { token: g4.token })).body;
  const dp1 = await queryOne<any>(pool, 'SELECT total_matches FROM user_profiles WHERE user_id = ?', [g4.id]);
  check('leaving the last human seat ends the practice match', Boolean(D.completed), D.completed);
  check('practice leaves wallet and stats untouched', dw1.available === dw0.available && dw1.reserved === 0 && dp1.total_matches === dp0.total_matches, { dw0, dw1, dp0, dp1 });
  const dh = await api('GET', '/me/matches', { token: g4.token });
  check('history shows it as practice', dh.body.items.find((x: any) => x.id === bm.body.matchId)?.mode === 'practice');
  D.close();

  console.log('\n▶ Missed turns: never played for you, 3 in total = out, can keep watching');
  const slowCat = await api('POST', '/admin/categories', {
    token: admin,
    body: { mode: 'classic', name: `E2E slow ${Date.now()}`, entryFee: 0, playerCount: 4, matchmakingTimeoutSeconds: 5, botFillEnabled: true, minHumanPlayers: 1, turnTimeoutSeconds: 5, commissionPercent: 0, winnerReward: 0 },
  });
  const [ge, gf] = [await guest('idle'), await guest('active')];
  const E = new Client(ge.token, 'E');
  const F = new Client(gf.token, 'F');
  await Promise.all([E.ready(), F.ready()]);
  await api('POST', '/matchmaking/join', { token: ge.token, idem: idem(), body: { categoryId: slowCat.body.id } });
  await api('POST', '/matchmaking/join', { token: gf.token, idem: idem(), body: { categoryId: slowCat.body.id } });
  await waitFor(() => E.matchId && F.matchId, 15000);
  const slowId = E.matchId!;
  await E.join(slowId);
  await F.join(slowId);
  F.autoplay = true; // F (and the filled seats) play; E never acts
  void F.tick();
  const eOut = await waitFor(() => E.events.some((e) => e.event === 'player:forfeited' && e.data.seat === E.mySeat && e.data.reason === 'missed_turns'), 90000, 250);
  const eTimeouts = E.events.filter((e) => e.event === 'player:timeout' && e.data.seat === E.mySeat).map((e) => e.data.missedTurns);
  check('each expired turn counts as a miss (1, 2, 3)', eTimeouts.join(',') === '1,2,3', eTimeouts);
  const eRolls = E.events.filter((e) => e.event === 'dice:result' && e.data.seat === E.mySeat).length;
  check('nothing was played on the idle player\'s behalf', eRolls === 0, eRolls);
  check('3 missed turns → out', Boolean(eOut));
  const eventsAtOut = E.events.length;
  const stillWatching = await waitFor(() => E.events.slice(eventsAtOut).some((e) => e.event === 'game:events'), 15000);
  check('out player keeps receiving the live game (spectating)', Boolean(stillWatching) && !E.completed);
  const eActive = await api('GET', '/matches/active', { token: ge.token });
  check('out player can reopen the match to watch', eActive.body.match?.matchId === slowId && eActive.body.match.game.players[E.mySeat!].active === false);
  const eRoll = await E.emit('dice:roll', { matchId: slowId, stateVersion: E.game!.version });
  check('out player cannot act any more', !eRoll.ok, eRoll);
  await E.emit('match:leave', { matchId: slowId });
  check('leaving after being out just stops watching', (await api('GET', '/matches/active', { token: ge.token })).body.match === null);

  console.log('\n▶ Joining another game takes you out of the current one');
  const fw0 = (await api('GET', '/me/wallet', { token: gf.token })).body;
  const pr = practiceList.find((c: any) => c.playerCount === 2);
  F.autoplay = false;
  const sw = await api('POST', '/matches/practice', { token: gf.token, idem: idem(), body: { categoryId: pr.id } });
  check('starting a practice match while in a live match succeeds', sw.status === 201 && sw.body.matchId !== slowId, sw.body);
  const oldSeat = await queryOne<any>(pool, 'SELECT mp.seat FROM match_players mp WHERE mp.match_id = ? AND mp.user_id = ?', [slowId, gf.id]);
  const forfeitedOld = await waitFor(() => F.events.some((e) => e.event === 'player:forfeited' && e.data.seat === oldSeat.seat && e.data.reason === 'left'), 5000);
  check('the previous match was forfeited automatically', Boolean(forfeitedOld));
  check('active match now points at the new one', (await api('GET', '/matches/active', { token: gf.token })).body.match?.matchId === sw.body.matchId);
  const slowDone = await waitFor(async () => (await queryOne<any>(pool, 'SELECT status FROM matches WHERE id = ?', [slowId]))?.status === 'completed', 10000);
  check('a match with no humans left ends', Boolean(slowDone));
  const qj = await api('POST', '/matchmaking/join', { token: gf.token, idem: idem(), body: { categoryId: 1 } });
  check('queueing for a classic table leaves the practice match', qj.status === 201 && (await api('GET', '/matches/active', { token: gf.token })).body.match === null, qj.body);
  const fw1 = (await api('GET', '/me/wallet', { token: gf.token })).body;
  check('only the new entry fee is held', fw1.reserved === 10 && fw1.available === fw0.available - 10, { fw0, fw1 });
  const sw2 = await api('POST', '/matches/practice', { token: gf.token, idem: idem(), body: { categoryId: pr.id } });
  const fw2 = (await api('GET', '/me/wallet', { token: gf.token })).body;
  check('starting practice cancels the open search and refunds its hold', sw2.status === 201 && fw2.reserved === 0 && fw2.available === fw0.available, fw2);
  await F.emit('match:leave', { matchId: sw2.body.matchId });
  E.close();
  F.close();

  console.log('\n▶ Coin recharge (UPI, admin-approved)');
  await setS('recharge.upi_id', 'ludo.e2e@okaxis');
  await setS('recharge.enabled', true);
  const badUpi = await setS('recharge.upi_id', 'not a upi id');
  check('UPI ID setting is validated', badUpi.status === 422);
  const rc = await guest('rc');
  const rc2 = await guest('rc2');
  const ro = await api('GET', '/recharge', { token: rc.token });
  check('player sees packs and where to pay', ro.status === 200 && ro.body.enabled && ro.body.upiId === 'ludo.e2e@okaxis' && ro.body.packs.length > 0, ro.body);
  const packR = ro.body.packs.find((p: any) => p.bonusCoins > 0) ?? ro.body.packs[0];
  const utr = String(Date.now()).slice(-12).padStart(12, '4');
  const badUtr = await api('POST', '/recharge/requests', { token: rc.token, idem: idem(), body: { packId: packR.id, utr: '12' } });
  check('malformed UTR rejected', badUtr.status === 422);
  const sub1 = await api('POST', '/recharge/requests', { token: rc.token, idem: idem(), body: { packId: packR.id, utr: `${utr.slice(0, 4)} ${utr.slice(4)}` } });
  check('request submitted as pending (UTR normalised)', sub1.status === 201 && sub1.body.status === 'pending' && sub1.body.utr === utr, sub1.body);
  const dupUtr = await api('POST', '/recharge/requests', { token: rc2.token, idem: idem(), body: { packId: packR.id, utr } });
  check('same UTR cannot be claimed twice', dupUtr.status === 409 && dupUtr.body.error.code === 'UTR_ALREADY_USED');
  const rw0 = (await api('GET', '/me/wallet', { token: rc.token })).body;
  const pend = await api('GET', '/admin/recharge/requests?status=pending', { token: admin });
  check('admin sees the pending request', pend.body.items.some((r: any) => r.id === sub1.body.id) && pend.body.pendingCount >= 1);
  const ap = await api('POST', `/admin/recharge/requests/${sub1.body.id}/approve`, { token: admin, body: {} });
  const rw1 = (await api('GET', '/me/wallet', { token: rc.token })).body;
  check('approval credits points + bonus once', ap.status === 200 && rw1.available - rw0.available === packR.totalCoins, { rw0, rw1, packR });
  const ap2 = await api('POST', `/admin/recharge/requests/${sub1.body.id}/approve`, { token: admin, body: {} });
  check('a request cannot be approved twice', ap2.status === 409 && (await api('GET', '/me/wallet', { token: rc.token })).body.available === rw1.available);
  const utr2 = `${utr.slice(0, 11)}${(Number(utr.slice(-1)) + 1) % 10}`;
  const sub2 = await api('POST', '/recharge/requests', { token: rc2.token, idem: idem(), body: { packId: packR.id, utr: utr2 } });
  const noReason = await api('POST', `/admin/recharge/requests/${sub2.body.id}/reject`, { token: admin, body: {} });
  check('rejecting needs a reason for the player', noReason.status === 422);
  const rj = await api('POST', `/admin/recharge/requests/${sub2.body.id}/reject`, { token: admin, body: { note: 'No payment found for this UTR' } });
  const rc2list = (await api('GET', '/recharge', { token: rc2.token })).body.requests;
  check('rejection is shown to the player with the reason', rj.status === 200 && rc2list[0].status === 'rejected' && rc2list[0].note === 'No payment found for this UTR');
  const resub = await api('POST', '/recharge/requests', { token: rc2.token, idem: idem(), body: { packId: packR.id, utr: utr2 } });
  check('a rejected UTR can be resubmitted', resub.status === 201, resub.body);
  const rtx = await queryOne<any>(pool, "SELECT COUNT(*) n FROM wallet_transactions WHERE type = 'recharge' AND reference_id = ?", [String(sub1.body.id)]);
  check('exactly one ledger transaction for the recharge', Number(rtx.n) === 1);
  await setS('recharge.enabled', false);
  check('recharge can be switched off', (await api('GET', '/recharge', { token: rc.token })).body.enabled === false);

  console.log('\n▶ Admin: bots, CSV import, point adjustment, audit');
  const nb = await api('POST', '/admin/bots', { token: admin, body: { name: `E2E Bot ${Date.now() % 1e6}`, avatarUrl: 'https://example.com/a.png', difficulty: 'hard', winningPotency: 75, playingStyle: 'aggressive' } });
  check('create bot', nb.status === 201);
  const badPot = await api('POST', '/admin/bots', { token: admin, body: { name: 'Bad Potency', difficulty: 'hard', winningPotency: 5 } });
  check('potency outside 10–100 rejected', badPot.status === 422);
  const csv = [
    'bot_name,image_url,description,difficulty,winning_potency,status',
    `CSV Lion ${Date.now() % 1e6},https://example.com/lucky.png,Strategic player,medium,65,active`,
    `CSV Tiger ${Date.now() % 1e6},https://example.com/t.png,Fast,hard,85,inactive`,
    'Aarav K,https://example.com/dup.png,dup of seeded opponent,medium,50,active',
    `Bad Row ${Date.now() % 1e6},not-a-url,x,ultra,150,active`,
    `CSV Lion ${Date.now() % 1e6},https://example.com/dup2.png,dup in file,easy,20,active`,
  ].join('\n');
  const fd = new FormData();
  fd.append('file', new Blob([csv], { type: 'text/csv' }), 'bots.csv');
  const pv: any = await fetch(`${API}/admin/bots/import/preview`, { method: 'POST', headers: { authorization: `Bearer ${admin}` }, body: fd }).then((r) => r.json());
  check('CSV preview: 2 valid, 3 failed with row errors', pv.validCount === 2 && pv.failedCount === 3, pv);
  check('CSV errors name fields (duplicate, url, difficulty, potency)', ['bot_name', 'image_url', 'difficulty', 'winning_potency'].every((f) => pv.errors.some((e: any) => e.field === f)));
  const cm = await api('POST', `/admin/bots/import/${pv.importId}/commit`, { token: admin, body: {} });
  check('partial import committed', cm.body.imported === 2, cm.body);
  const cm2 = await api('POST', `/admin/bots/import/${pv.importId}/commit`, { token: admin, body: {} });
  check('import cannot be committed twice', cm2.status === 409);
  const failedCsv = await api('GET', `/admin/bots/imports/${pv.importId}/failed.csv`, { token: admin });
  check('failed rows downloadable as CSV', typeof failedCsv.body === 'string' && failedCsv.body.split('\n').length === 4);
  const badHeaders = new FormData();
  badHeaders.append('file', new Blob(['name,img\nx,y'], { type: 'text/csv' }), 'x.csv');
  const bh = await fetch(`${API}/admin/bots/import/preview`, { method: 'POST', headers: { authorization: `Bearer ${admin}` }, body: badHeaders });
  check('CSV with wrong headers rejected', bh.status === 422);

  const adjKey = idem();
  const adj1 = await api('POST', `/admin/users/${g4.id}/points`, { token: admin, idem: adjKey, body: { amount: 250, reason: 'e2e goodwill', confirm: true } });
  const adj2 = await api('POST', `/admin/users/${g4.id}/points`, { token: admin, idem: adjKey, body: { amount: 250, reason: 'e2e goodwill', confirm: true } });
  const g4w = (await api('GET', '/me/wallet', { token: g4.token })).body;
  check('admin adjustment applied once despite retry', adj1.status === 200 && adj2.headers.get('idempotent-replayed') === 'true' && g4w.available === 200 + 250, g4w);
  const noConfirm = await api('POST', `/admin/users/${g4.id}/points`, { token: admin, idem: idem(), body: { amount: 5, reason: 'x' } });
  check('sensitive action requires confirmation', noConfirm.status === 422);
  const big = await api('POST', `/admin/users/${g4.id}/points`, { token: admin, idem: idem(), body: { amount: 50000, reason: 'big one', confirm: true } });
  check('large adjustment requires password re-entry', big.status === 403);
  const overdraw = await api('POST', `/admin/users/${g4.id}/points`, { token: admin, idem: idem(), body: { amount: -9999, reason: 'overdraw', confirm: true } });
  check('debit can never make a balance negative', overdraw.status === 402);
  const logs = await api('GET', '/admin/audit-logs', { token: admin });
  check('audit log records admin actions', logs.body.items.some((l: any) => l.action === 'wallet.adjust') && logs.body.items.some((l: any) => l.action === 'settings.update'));
  const dash = await api('GET', '/admin/dashboard', { token: admin });
  check('dashboard stats', dash.status === 200 && Number(dash.body.users.total) > 0);
  const ban = await api('POST', `/admin/users/${g2.id}/status`, { token: admin, body: { status: 'banned', reason: 'e2e test', confirm: true } });
  const bannedMe = await api('GET', '/me', { token: g2.token });
  check('banned user is locked out immediately', ban.status === 200 && bannedMe.status === 403, bannedMe.body);

  console.log('\n▶ Tournament: registration, bot fill, bracket, progression, prizes');
  const now = Date.now();
  const tBody = (name: string, closeIn: number) => ({
    name, entryFee: 50, maxParticipants: 8, minParticipants: 2,
    registrationOpensAt: new Date(now - 60000).toISOString(), registrationClosesAt: new Date(now + closeIn).toISOString(), startsAt: new Date(now + closeIn + 1500).toISOString(),
    roundIntervalMinutes: 2, checkInSeconds: 30, botFillEnabled: true, botFillDifficulty: 'medium', thirdPlaceMatch: true,
    prizes: [{ place: 1, amount: 200 }, { place: 2, amount: 100 }, { place: 3, amount: 50 }],
  });
  const tc = await api('POST', '/admin/tournaments', { token: admin, body: tBody(`E2E Cup ${now}`, 9000) });
  check('admin creates tournament', tc.status === 201, tc.body);
  const tid = tc.body.id;
  await waitFor(async () => (await api('GET', `/tournaments/${tid}`)).body.status === 'registration_open', 8000);
  const players = await Promise.all(['t1', 't2', 't3'].map((t) => guest(t)));
  const regs = await Promise.all(players.map((p) => api('POST', `/tournaments/${tid}/register`, { token: p.token, idem: idem() })));
  check('3 players register (entry debited)', regs.every((r) => r.status === 201), regs.map((r) => r.body));
  const dupReg = await api('POST', `/tournaments/${tid}/register`, { token: players[0].token, idem: idem() });
  check('duplicate registration prevented', dupReg.status === 409 && dupReg.body.error.code === 'ALREADY_REGISTERED');
  const wd = await guest('wd');
  await api('POST', `/tournaments/${tid}/register`, { token: wd.token, idem: idem() });
  const wdr = await api('POST', `/tournaments/${tid}/withdraw`, { token: wd.token, idem: idem() });
  const wdw = (await api('GET', '/me/wallet', { token: wd.token })).body;
  check('withdraw refunds entry', wdr.status === 200 && wdw.available === 200, wdw);
  const p0w = (await api('GET', '/me/wallet', { token: players[0].token })).body;
  check('entry fee deducted on registration', p0w.available === 150);

  const tClients = players.map((p, i) => new Client(p.token, `T${i}`));
  await Promise.all(tClients.map((c) => c.ready()));
  const bracketReady = await waitFor(async () => {
    const b = await api('GET', `/tournaments/${tid}/bracket`);
    return b.body.rounds?.length ? b.body : null;
  }, 20000);
  check('bracket generated at registration close (3 humans + 1 bot → 4, 2 rounds + 3rd place)', bracketReady && bracketReady.bracketSize === 4 && bracketReady.rounds.length === 2, bracketReady?.bracketSize);
  const botCount = await queryOne<any>(pool, 'SELECT COUNT(*) n FROM tournament_participants WHERE tournament_id = ? AND is_bot = 1', [tid]);
  check('exactly one bot filled the empty seat', Number(botCount.n) === 1);

  // Resolve round 1 quickly: whoever's match is called leaves once, so their opponent advances.
  const resolveRound = async (round: number) => {
    const calls = await waitFor(async () => {
      const rows = await query<any>(pool, "SELECT id, match_id, status FROM tournament_matches WHERE tournament_id = ? AND round_number = ? AND status IN ('in_progress','completed','walkover')", [tid, round]);
      const all = await query<any>(pool, 'SELECT id FROM tournament_matches WHERE tournament_id = ? AND round_number = ?', [tid, round]);
      return rows.length === all.length ? rows : null;
    }, 20000);
    for (const tm of calls ?? []) {
      if (!tm.match_id || tm.status !== 'in_progress') continue;
      const seats = await query<any>(pool, 'SELECT user_id FROM match_players WHERE match_id = ? AND user_id IS NOT NULL', [tm.match_id]);
      const leaver = tClients.find((c) => players[tClients.indexOf(c)].id === seats[0].user_id)!;
      await leaver.join(tm.match_id);
      await leaver.emit('match:leave', { matchId: tm.match_id });
    }
    return waitFor(async () => {
      const open = await query<any>(pool, "SELECT id FROM tournament_matches WHERE tournament_id = ? AND round_number = ? AND status NOT IN ('completed','walkover','cancelled')", [tid, round]);
      return open.length === 0;
    }, 20000);
  };
  check('round 1 matches launched and resolved', await resolveRound(1));
  // fast-forward round 2 schedule (normally round_interval_minutes later)
  await execute(pool, 'UPDATE tournament_matches SET scheduled_at = UTC_TIMESTAMP(3) WHERE tournament_id = ? AND round_number = 2', [tid]);
  await tournaments.startDueMatches(tid);
  check('final and third-place matches resolved', await resolveRound(2));
  const final = await waitFor(async () => {
    const t = await api('GET', `/tournaments/${tid}`);
    return t.body.status === 'completed' ? t.body : null;
  }, 15000);
  check('tournament finalized', final, final?.status);
  const prizes = await query<any>(pool, 'SELECT place, awarded_participant_id, awarded_user_id, transaction_id FROM tournament_prizes WHERE tournament_id = ? ORDER BY place', [tid]);
  check('places 1–3 awarded', prizes.every((p) => p.awarded_participant_id), prizes);
  check('human prize winners got a ledger transaction; bots never get paid', prizes.every((p) => (p.awarded_user_id ? p.transaction_id : !p.transaction_id)));

  console.log('\n▶ Tournament with bot-vs-bot simulation + admin cancellation refunds');
  const tc2 = await api('POST', '/admin/tournaments', { token: admin, body: { ...tBody(`E2E Solo ${Date.now()}`, 0), minParticipants: 4, registrationClosesAt: new Date(Date.now() + 6000).toISOString(), startsAt: new Date(Date.now() + 7500).toISOString() } });
  const solo = await guest('solo');
  await waitFor(async () => (await api('GET', `/tournaments/${tc2.body.id}`)).body.status === 'registration_open', 5000);
  const soloReg = await api('POST', `/tournaments/${tc2.body.id}/register`, { token: solo.token, idem: idem() });
  check('solo player registers before close', soloReg.status === 201, soloReg.body);
  const tc3 = await api('POST', '/admin/tournaments', { token: admin, body: { ...tBody(`E2E Empty ${Date.now()}`, 0), registrationClosesAt: new Date(Date.now() + 3000).toISOString(), startsAt: new Date(Date.now() + 4000).toISOString() } });
  const emptyT = await waitFor(async () => { const t = await api('GET', `/tournaments/${tc3.body.id}`); return t.body.status === 'cancelled' ? t.body : null; }, 15000);
  check('tournament with zero human registrations is cancelled, not run with bots only', emptyT);
  const sim = await waitFor(async () => {
    const r = await query<any>(pool, "SELECT result_reason FROM tournament_matches WHERE tournament_id = ? AND result_reason = 'simulated'", [tc2.body.id]);
    return r.length ? r : null;
  }, 20000);
  check('bot-vs-bot match resolved server-side with fair dice', sim);
  const cancelT = await api('POST', `/admin/tournaments/${tc2.body.id}/cancel`, { token: admin, idem: idem(), body: { confirm: true, reason: 'e2e cancel' } });
  const soloW = (await api('GET', '/me/wallet', { token: solo.token })).body;
  check('cancelling refunds human participants', cancelT.status === 200 && soloW.available === 200, { cancel: cancelT.body, soloW });
  tClients.forEach((c) => c.close());

  await setS('wallet.signup_bonus', 500);
  console.log('\n▶ Ledger integrity');
  const integrity = await wallet.verifyIntegrity();
  check('every transaction balances (debits = credits)', integrity.unbalancedTransactions === 0, integrity);
  check('wallet balances equal ledger sums', integrity.mismatchedWallets === 0, integrity);
  const neg = await queryOne<any>(pool, 'SELECT COUNT(*) n FROM user_wallets WHERE available < 0 OR reserved < 0');
  check('no negative balances anywhere', Number(neg.n) === 0);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) console.log('Failed:', failures);
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .finally(async () => {
    await closeQueues().catch(() => undefined);
    await closePool();
    await redis.quit();
    process.exit(failed ? 1 : 0);
  });
