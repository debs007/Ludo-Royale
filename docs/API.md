# REST API (v1)

Base URL: `/api/v1`. JSON in and out. Errors look like `{ "error": { "code", "message", "details?" } }`.

- **Auth:** `Authorization: Bearer <access token>`. Admin routes take an admin token.
- **Idempotency:** endpoints marked 🔁 require an `Idempotency-Key` header (8–128 characters). Replays return the original response with `Idempotent-Replayed: true`.
- **Rate limits:** 240 requests/min per token or IP globally; stricter limits on auth routes.

## Public

| Method | Path | Body / query | Notes |
|---|---|---|---|
| GET | `/config/public` | | Maintenance flag, Google client id, rules, timers, missed-turn limit, recharge on/off, animation config, quick-chat presets, avatars, push key |
| POST | `/auth/google` | `{ credential, deviceId? }` | `credential` is the Google ID token from Sign in with Google. Creates the player on first sign-in (Google name + photo, signup bonus); returns tokens and `isNew` |
| POST | `/auth/refresh` | `{ refreshToken }` | Rotates tokens; reuse revokes the family |
| GET | `/categories?mode=classic\|bot` | | Active match tables (cached) |
| GET | `/tournaments` · `/tournaments/:id` · `/tournaments/:id/bracket` · `/tournaments/:id/participants` | | Personalised fields when signed in |
| GET | `/leaderboard?period=weekly\|alltime` | | Top 50, plus your rank when signed in |

## Player (signed in)

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/logout` · GET `/auth/sessions` · DELETE `/auth/sessions/:id` | Session management |
| POST | `/auth/google/link` `{ credential }` | Link an existing guest account (from before guest sign-up was removed) to Google, keeping points and history |
| GET | `/me` · `/home` | Profile, stats, wallet, daily reward state; aggregated home feed |
| PATCH | `/me/profile` | `displayName`, `avatarUrl` (preset or uploaded), `bio`, `country` |
| POST | `/me/avatar` | multipart image, at most 2 MB; magic bytes are verified |
| GET | `/me/wallet` · `/me/transactions?before&limit` · `/me/matches` · `/me/tournaments` | Cursor pagination |
| POST 🔁 | `/rewards/daily/claim` | Streak based, one per UTC day |
| GET/POST | `/notifications` · `/notifications/read` `{ ids \| 'all' }` | |
| POST | `/push/subscribe` | Web Push subscription |
| POST 🔁 | `/matchmaking/join` `{ categoryId }` | Reserves the entry atomically. Takes the player out of any current match (forfeit, or stop watching if already out) and cancels a search on another table. `ALREADY_QUEUED` only when already searching this same table; `INSUFFICIENT_BALANCE` |
| POST 🔁 | `/matchmaking/cancel` | Releases the hold, or returns the match if one was just formed |
| GET | `/matchmaking/status` | |
| POST 🔁 | `/matches/practice` `{ categoryId }` | Free practice match, starts immediately, pays nothing and doesn't count in stats. Leaves any current match/search like `/matchmaking/join` |
| GET | `/matches/active` · `/matches/:id` | Live snapshot (also while watching after being out), or a summary for participants. Seats look the same for every opponent: no user/bot ids or opponent type |
| GET | `/recharge` | Packs, UPI ID/payee/instructions (when recharge is enabled) and the player's recent requests |
| POST 🔁 | `/recharge/requests` `{ packId, utr }` | Player says they paid; UTR is 10–22 letters/digits (spaces ignored). `UTR_ALREADY_USED`, `TOO_MANY_PENDING`, `RECHARGE_UNAVAILABLE` |
| POST 🔁 | `/tournaments/:id/register` · `/tournaments/:id/withdraw` | Entry is debited atomically; duplicates are prevented |

## Admin (`/api/v1/admin`, permission in brackets)

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/logout`, `GET /me` |
| Dashboard [dashboard.view] | `GET /dashboard`, `GET /live` |
| Players [users.view / users.manage / wallet.adjust] | `GET /users?search&status&page`, `GET /users/:id`, `GET /users/:id/transactions`, `GET /users/:id/matches`, `PATCH /users/:id`, `POST /users/:id/status {status, reason, confirm}`, `POST 🔁 /users/:id/points {amount, reason, confirm, password?}` (password required at 10,000 or more) |
| Bots [bots.view / bots.manage] | `GET /bots`, `GET /bots/stats`, `GET /bots/:id`, `POST /bots`, `PATCH /bots/:id`, `DELETE /bots/:id {reason, confirm}`, `POST /bots/upload-image`, `GET /bots/sample.csv`, `POST /bots/import/preview` (multipart `file`, `verifyImages`), `POST /bots/import/:id/commit`, `GET /bots/imports`, `GET /bots/imports/:id/failed.csv` |
| Recharge [recharge.manage] | `GET /recharge/requests?status&search&page` (with `pendingCount`), `POST /recharge/requests/:id/approve {note?}` (credits once), `POST /recharge/requests/:id/reject {note}` (note shown to the player), `GET/POST /recharge/packs`, `PUT/DELETE /recharge/packs/:id`. UPI ID, payee name, instructions and on/off are settings (`recharge.*`) |
| Tables [categories.manage] | `GET/POST /categories`, `PUT /categories/:id`, `POST /categories/:id/status`, `DELETE /categories/:id` |
| Matches [matches.view / matches.manage] | `GET /matches?status&mode&userId`, `GET /matches/:id` (players, event log, live state), `POST /matches/:id/cancel {reason, confirm}` (refunds) |
| Tournaments [tournaments.view / tournaments.manage] | `GET/POST /tournaments`, `GET/PUT /tournaments/:id`, `GET /tournaments/:id/participants`, `GET /tournaments/:id/bracket`, `POST 🔁 /tournaments/:id/cancel`, `POST /tournaments/:id/close-registration` |
| Content [content.manage] | `GET/POST /banners`, `PUT/DELETE /banners/:id`, `GET/POST /announcements`, `PUT/DELETE /announcements/:id`, `POST /uploads/:kind` |
| Settings [settings.manage] | `GET /settings`, `PUT /settings/:key {value, reason}` (validated per key) |
| Reports [reports.view] | `GET /reports?from=YYYY-MM-DD&to=YYYY-MM-DD` (daily users and matches, completion, tournaments, transactions by type, bot performance, commission and subsidy, suspicious events, shared-device accounts, ledger integrity) |
| Admins [admins.manage] | `GET/POST /admins`, `PATCH /admins/:id`, `GET /roles`, `POST /roles` |
| Audit [audit.view] | `GET /audit-logs?entityType&adminId&page` |

Health endpoints: `GET /health` (liveness) and `GET /ready` (MySQL + Redis) on the API. `GET /health` on each socket gateway.
