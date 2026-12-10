/**
 * Socket load test: N guest players are paired into real 2-player matches and play them to the end
 * over WebSockets, exercising matchmaking, the action pipeline, Redis locks, MySQL persistence and
 * settlement. Reports action ack latency percentiles and throughput.
 *
 *   npx tsx test/load/socket-load.ts --players 40 --category 1 [--think 400] [--minutes 4] [--api http://localhost:4000] [--ws http://localhost:4100]
 *
 * Run against a staging stack, never production (it creates guest accounts and spends their bonus).
 */
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { getLegalMoves, type GameState, type PublicGameState } from '@ludo/engine';
// Accounts are created in-process (not over HTTP) so the test doesn't trip the per-IP sign-up rate limit.
import { auth } from '../../src/services/auth.service';

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const PLAYERS = Number(arg('players', '40'));
const CATEGORY = Number(arg('category', '1'));
const API = `${arg('api', 'http://localhost:4000')}/api/v1`;
const WS = arg('ws', 'http://localhost:4100');
/** Human-like delay before each action (ms). 0 = machine speed (will hit the per-socket action rate limit by design). */
const THINK = Number(arg('think', '400'));
const latencies: number[] = [];
let errors = 0;
let completed = 0;
let disconnects = 0;
const burstAtLimit: number[] = [];
const errorCodes: Record<string, number> = {};

async function post(path: string, body: unknown, token?: string): Promise<any> {
  const r = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return r.json();
}

function player(token: string) {
  return new Promise<void>((resolve) => {
    const s: Socket = io(WS, { auth: { token }, transports: ['websocket'] });
    let game: PublicGameState | null = null;
    let seat: number | null = null;
    let matchId: string | null = null;
    let busy = false;
    let actedOn = -1; // act at most once per authoritative state version
    let started = false;
    const emit = (event: string, data: Record<string, unknown>) =>
      new Promise<any>((res) => {
        const t0 = performance.now();
        sent.push(t0);
        trail.push(`${Math.round(t0)} ${event} v${(data as any).stateVersion} tok${(data as any).tokenIndex ?? ''} | cur=${game?.currentSeat} ph=${game?.phase} dice=${game?.dice} me=${seat}`);
        s.timeout(10000).emit(event, { v: 1, actionId: randomUUID(), data }, (err: unknown, ack: any) => {
          latencies.push(performance.now() - t0);
          if (err || !ack?.ok) {
            errors++;
            const code = `${event}:${err ? 'TIMEOUT' : ack?.error?.code ?? 'UNKNOWN'}`;
            errorCodes[code] = (errorCodes[code] ?? 0) + 1;
            if (code.endsWith('RATE_LIMITED')) {
              burstAtLimit.push(sent.filter((t) => t > t0 - 1000).length);
              if (!dumped && process.env.TRAIL) {
                dumped = true;
                console.log(trail.slice(-16).join('\n'));
              }
            }
          }
          res(ack);
        });
      });
    const tick = async () => {
      if (!started || busy || !game || seat === null || !matchId || game.phase === 'finished' || game.currentSeat !== seat || game.version <= actedOn) return;
      busy = true;
      actedOn = game.version;
      if (THINK) await new Promise((r) => setTimeout(r, THINK * (0.5 + Math.random())));
      if (!game || game.version !== actedOn) {
        busy = false;
        return void tick();
      }
      if (game.phase === 'awaiting_roll') await emit('dice:roll', { matchId, stateVersion: game.version });
      else {
        const st = { ...game, consecutiveSixes: 0, players: game.players.map((p) => ({ ...p, hasCaptured: false })) } as unknown as GameState;
        const m = getLegalMoves(st, seat);
        if (m.length) await emit('token:move', { matchId, stateVersion: game.version, tokenIndex: m[Math.floor(Math.random() * m.length)].tokenIndex });
      }
      busy = false;
      void tick(); // an update may have arrived while our ack was in flight
    };
    s.on('match:created', async (env) => {
      matchId = env.data.matchId;
      const j = await emit('match:join', { matchId });
      seat = j.data.mySeat;
      game = j.data.game;
      await emit('match:ready', { matchId });
    });
    s.on('disconnect', (reason) => reason !== 'io client disconnect' && disconnects++);
    const sent: number[] = [];
    const trail: string[] = [];
    let dumped = false;
    s.on('match:started', () => {
      started = true;
      void tick();
    });
    s.on('game:events', (env) => {
      game = env.data.game;
      void tick();
    });
    s.on('match:completed', () => {
      completed++;
      setTimeout(() => {
        s.close();
        resolve();
      }, 1500); // let the final action's ack arrive before closing
    });
  });
}

async function main() {
  console.log(`Creating ${PLAYERS} guest players…`);
  const tokens: string[] = [];
  for (let i = 0; i < PLAYERS; i++) tokens.push((await auth.guest(`load-${randomUUID()}`, { ip: '127.0.0.1', userAgent: 'loadtest' })).accessToken);
  const t0 = Date.now();
  const games = tokens.map((t) => player(t));
  await new Promise((r) => setTimeout(r, 300));
  const joins = await Promise.all(tokens.map((t) => post('/matchmaking/join', { categoryId: CATEGORY }, t)));
  const failedJoins = joins.filter((j) => j.error);
  if (failedJoins.length) console.warn('join failures:', failedJoins.slice(0, 3));
  await Promise.race([Promise.all(games), new Promise((r) => setTimeout(r, Number(arg('minutes', '4')) * 60_000))]);
  const secs = (Date.now() - t0) / 1000;
  latencies.sort((a, b) => a - b);
  const p = (q: number) => latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))]?.toFixed(1);
  console.log({
    players: PLAYERS,
    matchesCompleted: completed / 2,
    seconds: secs.toFixed(1),
    actions: latencies.length,
    actionsPerSecond: (latencies.length / secs).toFixed(1),
    ackLatencyMs: { p50: p(0.5), p95: p(0.95), p99: p(0.99), max: latencies.at(-1)?.toFixed(1) },
    errors,
    errorCodes,
    disconnects,
    actionsInPrev1sWhenLimited: burstAtLimit.length ? { min: Math.min(...burstAtLimit), max: Math.max(...burstAtLimit) } : null,
  });
  process.exit(errors ? 1 : 0);
}
main();
