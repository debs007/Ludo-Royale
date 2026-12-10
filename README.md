# Ludo Royale — 3D Multiplayer Ludo Platform

A server-authoritative Ludo platform with a premium 3D client:

- **Player app** (Vue 3 + TypeScript + Tailwind), mobile portrait, PWA, packaged for Android as a TWA. The board is a vibrant 2D SVG with animated pawns; the dice is a real 3D cube (CSS 3D transforms). No WebGL needed.
- **Sign-in:** Google (Sign in with Google). New players get the admin-set sign-up bonus.
- **Practice:** free matches against computer opponents that pay nothing and don't count in stats. Players never see that any opponent is a computer, in practice or in classic tables where computer opponents fill empty seats.
- **Missed turns:** a missed turn is never played for you; 3 missed turns in a match and you're out, but you can keep watching. Leaving a live match shows a floating bubble (tap to return, drag to the bin to leave); joining another game leaves the current one.
- **Coin recharge:** admin-defined packs paid by UPI; players submit the UTR and an admin approves it to credit the points.
- **Backend** (Node.js + Fastify + TypeScript): REST API, Socket.IO real-time gateway, and BullMQ workers, run as separate PM2 processes.
- **MySQL 8** holds wallets, the ledger, matches and tournaments. **Redis** holds live match state, queues, presence, locks, rate limits and caches.
- **Admin console** (Vue 3 + Tailwind): players, bots and CSV import, match tables, tournaments, content, configuration, reports, RBAC and the audit log.

Points are virtual in-game points. There is no payment integration.

```
packages/engine   Pure TypeScript rules engine shared by server and client: board, rules, legal moves,
                  captures, win detection, bot strategy, knockout bracket, socket protocol types
apps/backend      API (src/server.ts) · socket gateway (src/socket-server.ts) · workers (src/worker.ts)
apps/web          Player app; board renderer in src/game (plain TypeScript + SVG/CSS, kept separate from the Vue UI)
apps/admin        Admin console
deploy/           PM2, Nginx, provisioning and deploy scripts, MySQL/Redis config, Android TWA
docs/             ARCHITECTURE, API, SOCKETS, DEPLOYMENT
```

## Quick start (development)

Requirements: Node 20+, MySQL 8, Redis 6+.

```bash
npm install
cp apps/backend/.env.example apps/backend/.env   # set DB_*, REDIS_URL, JWT secrets, GOOGLE_CLIENT_ID
npm run build -w @ludo/engine
npm run migrate                                  # applies apps/backend/src/migrations/*.sql
npm run seed -- --demo                           # roles, super admin (password printed once), tables, 24 bots, demo content

# four terminals (or use PM2 with deploy/ecosystem.config.cjs)
npm run dev:api        # :4000
npm run dev:socket     # :4100
npm run dev:worker
npm run dev:web        # :5173, proxies /api and /socket.io
npm run dev:admin      # :5174
```

Set `DB_SOCKET=/var/run/mysqld/mysqld.sock` when MySQL runs on the same machine. This avoids sending passwords over TCP without TLS. Use `DB_SSL=true` for a remote database.

## Testing

| Command | What it covers |
|---|---|
| `npm test` | Engine unit tests (29): dice, release, movement, captures, safe cells, blockades, home column, exact finish, three sixes, forfeits, win detection, bracket/bye generation for 1,000 players, bot strategy (high potency beats low potency over 300 games using the **same fair dice**). Backend unit tests: scheduling with per-day match caps. |
| `npm run test:e2e -w @ludo/backend` | 123 end-to-end checks against the live API, socket server and worker. Start the API with `GOOGLE_CLIENT_ID=e2e-client.apps.googleusercontent.com GOOGLE_JWKS_URL=http://127.0.0.1:4998/jwks` (the suite runs a local stand-in for Google's signing keys; production refuses that override). Covers Google sign-in (new and returning player, wrong audience, unverified email, expired and forged tokens), guest-to-Google linking (guest sign-up removed), refresh-token rotation and reuse detection, idempotency replay, 10 concurrent joins producing exactly one entry hold, full human-vs-human games over WebSockets with disconnect/reconnect, out-of-turn, stale-version and replayed actions rejected, settlement and commission, computer opponents filling seats after the matchmaking timeout while seats look identical to players, free practice that leaves wallet and stats untouched, missed turns (nothing played for you, 3 = out, keep watching), auto-leaving the current match when starting another, UPI recharge (UTR validation, duplicate UTR, single credit on approval, rejection with reason), CSV import with partial failure, audited admin adjustments, ban lockout, the tournament lifecycle (registration, duplicate prevention, withdrawal refund, bot fill, bracket, progression, prizes, bot-vs-bot simulation, cancellation refunds) and ledger integrity. |
| `npm run loadtest -w @ludo/backend -- --players 200 --think 400` | N players paired into real matches and played to completion over sockets, with human-like think time. Reports ack latency percentiles, throughput, error codes and disconnects. `--think 0` plays at machine speed and deliberately trips the per-socket action limit (8/s), which is expected. |

## Key design decisions

- **Server-authoritative play.** Dice come from Node's CSPRNG (`crypto.randomInt`). Every roll and move is checked by the shared engine on the server, against the current turn, the phase and the client's `stateVersion`, with an `actionId` to block replays. The client only sends intents and animates the events the server sends back.
- **Bot "winning potency" (10–100)** changes decision quality only: noise, blunder rate and how much the bot weighs risk. It never touches dice or match outcomes, and the engine tests prove it.
- **Money is safe even under concurrency.** Every wallet mutation runs in a MySQL transaction with `SELECT … FOR UPDATE`. Each operation is idempotent through a unique `(user, type, reference)` key. Every transaction writes balanced double-entry ledger lines. Balances have DB `CHECK (>= 0)` constraints. HTTP endpoints that move points also require an `Idempotency-Key`.
- **No in-memory timers for anything critical.** Turn timeouts, bot moves, reconnection grace, matchmaking timeouts and tournament lifecycle steps are persisted BullMQ jobs keyed by state version. A recovery sweep runs every minute and re-drives anything stuck: it restores lost Redis state from MySQL snapshots plus event replay, settles finished matches, and re-enqueues lost jobs.
- **Horizontal scale.** The API is stateless. Several socket gateways share state through Redis (adapter + emitter). Workers can run as two or more processes because every job re-checks state.

See `docs/ARCHITECTURE.md` for the full design and `docs/DEPLOYMENT.md` for production setup.

## Known gaps and decisions to make

- **Google sign-in** needs a Google Cloud OAuth client (see `docs/DEPLOYMENT.md`). It couldn't be exercised against real Google from the build sandbox; token verification is covered by tests with locally signed tokens.
- **Push notifications:** web push (VAPID) works where the browser/TWA allows it. Native FCM for the TWA is not included.
- **Rules not implemented:** "must capture before entering home" is a variant that isn't supported. All other listed rules are admin-configurable.
- **Bot reward farming:** bot tables are seeded with conservative rewards. Monitor *Reports → Bot performance* and tune rewards per difficulty.
- **Leaderboards** are weekly and all-time, ranked by wins with points earned as the tie-break. They exclude tournament games.
- **Load numbers** in this repo come from a 2-core sandbox running every component at once. Do capacity planning on your own hardware with the load tool.
