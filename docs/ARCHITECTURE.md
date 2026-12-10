# Architecture

## Processes

```
            ┌──────────── Nginx (TLS, static files, rate limits) ────────────┐
 Player app │  /            → apps/web/dist (PWA)                             │
 (TWA/PWA)  │  /api/*       → ludo-api   (PM2 cluster, stateless Fastify)     │
            │  /socket.io/* → ludo-socket-1..N (ip_hash)                      │
 Admin      │  admin host   → apps/admin/dist, /api/v1/admin/* → ludo-api     │
            └─────────────────────────────────────────────────────────────────┘
                    │                    │                     │
                    ▼                    ▼                     ▼
               MySQL 8 (source of truth)   Redis (state, queues, pub/sub)   ludo-worker (BullMQ)
```

| Process | Entry | Responsibilities |
|---|---|---|
| API | `src/server.ts` | Auth, profile, wallet reads, matchmaking/bot-match creation, tournaments, admin. Stateless. |
| Socket gateway | `src/socket-server.ts` | JWT socket auth, rooms (`user:{id}`, `match:{id}`), game actions, presence, chat presets. Redis adapter connects the instances. |
| Worker | `src/worker.ts` | Turn timeouts, bot moves, reconnection grace, match start/duration limits, settlement retries, matchmaking timeouts, tournament lifecycle, web push, recovery sweep, cleanup, daily ledger check. |

The API and worker reach sockets through the Socket.IO **Redis emitter** (`sockets/realtime.ts`), so any process can broadcast to any player.

## Match lifecycle

1. **Creation** (`matches/match.service.ts#create`): seats are shuffled with crypto randomness. One MySQL transaction inserts the `matches` and `match_players` rows and flips the reserved matchmaking tickets to `matched`, using a conditional update so a concurrent cancel can't win. The runtime state goes to Redis, a first snapshot goes to MySQL, and a `match.start` job is scheduled.
2. **Start:** when every human is ready, or the countdown ends. In tournaments, a human who never checked in forfeits (no-show).
3. **Actions** (`matches/match.runtime.ts#mutate`). Every change, whether from a socket, a worker or a timer, goes through one pipeline:
   `Redis lock (match) → load state → validate (seat, turn, phase, stateVersion, actionId) → apply engine transition → schedule turn-timeout / bot job for the new version → save Redis → append match_events (+ snapshot every N versions) → unlock → broadcast`.
   Jobs carry the version they were scheduled for, so a stale job is a no-op.
4. **Timeouts:** nothing is ever played on a player's behalf. An expired turn is lost (even after rolling) and `missedTurns` goes up; it counts the whole match and never resets. At `game.max_missed_turns` (default 3) the player forfeits but stays in the match room and can watch to the end.
5. **Disconnects:** the seat is marked disconnected and kept; its turns simply time out (and count as misses) until the player reconnects (`match:join` / `match:reconnect` returns the authoritative snapshot).
6. **One game at a time:** starting matchmaking or a practice match, or opening another live match you're seated in, takes you out of the current one (forfeit if still playing, otherwise you just stop watching) and cancels any open search with a refund. The player app shows a stepped-out live match as a floating bubble: tap to return, drag to the bin to leave.
7. **Computer opponents are invisible to players:** snapshots, results, tables, tournaments and history carry no user/bot ids, opponent-type flags or seat-filling settings; computer-opponent games are reported as `practice`. Only the admin API exposes them.
6. **Finish → settlement** (`matches.settle`): one transaction with a row lock on the match and a `settlement_status` guard. It captures each entry hold, pays rewards by rank, and balances the match pool: any surplus goes to commission, and any shortfall when bots filled seats is covered by house subsidy. It then updates stats and bot statistics and writes the final snapshot. Calling it twice is a no-op.
7. **No humans left:** if every human seat has forfeited, the match ends immediately instead of letting bots play unwatched.

### Recovery
If Redis loses a match, `loadRuntime` rebuilds it from the latest `match_snapshots` row and **replays** `match_events` recorded after it through the same engine. Every minute the recovery sweep finds DB-live matches and does one of four things:
- restores their state
- re-arms their timers
- settles them
- cancels and refunds them, if nothing can be recovered

## Wallet and ledger

- `user_wallets(available, reserved)` has `CHECK >= 0`.
- `wallet_transactions` gets one row per business operation, with a **unique `(user, type, reference_type, reference_id)`** key. That makes every reward, deduction and refund idempotent at the database level.
- `wallet_ledger_entries` holds two lines per transaction (debit = value leaves an account, credit = value enters it). Accounts are `user:{id}:available`, `user:{id}:reserved`, `system:match_pool`, `system:commission`, `system:house_subsidy`, `system:tournament_pool`, `system:promotions` and `system:admin`.
- Flow for a classic match: `reserve` (available → reserved) when joining the queue; `release` on cancel/timeout; `capture` (reserved → match pool) and `credit` (match pool → winner) at settlement.
- `wallet.verifyIntegrity()` checks that every transaction balances and that each wallet equals its ledger sum. It runs daily and shows on the Reports page.

## Idempotency

`Idempotency-Key` header (`services/idempotency.service.ts`): the key is stored with its owner, scope, request hash and result.
- Same key and same payload: the stored response is replayed.
- Same key and a different payload: 422.
- A request still in progress: 409.
- 4xx responses are stored as final. 5xx responses free the key for a retry.

Required on matchmaking join/cancel, bot matches, daily rewards, tournament register/withdraw/cancel and admin point adjustments.

## Matchmaking

There is one Redis sorted set per category (FIFO), and every queue mutation holds a Redis lock for that category.
- **On join:** the entry is reserved, the ticket is enqueued, and the server immediately tries to form full matches.
- **When a ticket's timeout job fires:** if the category allows bot filling and at least `min_human_players` are queued, the empty seats get bots. Otherwise the ticket expires and its hold is released.

## Tournaments

- **Lifecycle jobs** (durable): open registration, then close registration, then start due matches at each scheduled wave, then finalize.
- **At close:** bots fill the bracket up to the next power of two (capped at the maximum participants) when enabled. Seeding uses a crypto shuffle. `generateBracket` uses standard seed order, so byes go to top seeds and a bye never meets a bye. An optional third-place match takes the semi-final losers.
- **Scheduling** (`tournaments/schedule.ts`): rounds run in order with the configured interval. If a calendar day reaches `max_matches_per_day` (at most 500), the remaining matches move to the next day. A match never starts before its feeders.
- **Progression** happens inside a transaction (`advance`): the winner moves into the next slot and the loser into the third-place match or elimination. Byes and double no-shows resolve as walkovers, recursively.
- **Bot vs bot** matches are played instantly server-side with the same engine and crypto dice.
- **Prizes** are credited from `system:tournament_pool`. A prize won by a bot is recorded but not paid out. Cancelling refunds every human who has not already been refunded.

## Anti-cheat and security

- Server-generated dice and server-validated moves. Clients never send positions, winners or reward amounts.
- `stateVersion` checks plus a per-match set of recent `actionId`s reject stale and replayed actions. A per-socket token bucket limits action spam. Repeated rule violations are logged to `security_events` (Reports → Suspicious activity).
- `match_events` is a full, append-only audit trail of every accepted action.
- Google ID tokens are verified server-side (signature, issuer, audience, expiry, verified email). Access JWTs last 15 minutes. Refresh tokens are opaque, stored hashed and rotated on use; reusing one revokes the whole token family. Banning or suspending a player revokes their sessions immediately.
- Admin: separate JWT secret plus a Redis session (server-side logout), RBAC permissions, a 15-minute lockout after 5 failed logins, a reason and confirmation for sensitive actions, password re-entry for large point adjustments, and an `admin_audit_logs` entry with before/after for every mutation.
- Fastify: helmet, CORS allow-list, Redis-backed rate limits (global, plus stricter limits on auth), body size limits, and zod validation on every input. All SQL is parameterised. Uploads are verified by magic bytes, not by the client's MIME type.

## Client rendering (apps/web/src/game)

- `boardSvg.ts` draws the whole 2D board once as an SVG from the engine's layout: gold rim, gradient yards with a dotted texture, bevelled cells, star safe cells, start arrows, coloured home lanes and the crown centre. It is rotated so the local player's yard is bottom-left.
- `Tokens2D.ts` renders the pawns as DOM elements moved only with composited `transform`s (cheap on mid-range phones). It handles cell-by-cell hops, the release jump, capture spin-back, finish shrink, stacking, and a bouncing pointer, ring and glow on movable pawns.
- `Dice3D.ts` is a real 3D cube made with CSS 3D transforms (six pip faces plus an inner core so no gaps show). A roll is a throw arc with damped bounces and a multi-axis spin that lands on the **server's** value, resting slightly tilted so it reads as solid.
- `GameController.ts` queues server events and animates them in order. It fast-forwards if more than 3 batches are waiting, and after each batch it **reconciles** to the authoritative state. Particle and glow effects are skipped with reduced motion, the "Reduced effects" setting, or low-memory devices.

## Authentication

Players sign in with Google Identity Services. The app sends the Google ID token to `POST /auth/google`; the API verifies its RS256 signature against Google's published keys (cached, rotated automatically), plus issuer, audience (`GOOGLE_CLIENT_ID`), expiry and verified email. Players are matched by Google account id, then by verified email, and created on first sign-in with their Google name and photo. There is no guest sign-up; guest accounts created earlier can still link Google (`POST /auth/google/link`) and keep their points and history. The API then issues its own 15-minute access JWT and a rotating refresh token, as before.
