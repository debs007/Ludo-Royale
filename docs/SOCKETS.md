# Real-time protocol (Socket.IO, v1)

Connect to `/socket.io` with `auth: { token: <access JWT> }` (websocket transport). Types live in `packages/engine/src/protocol.ts`.

**Client → server** messages are emitted with an acknowledgement callback:

```ts
socket.emit(event, { v: 1, actionId: '<uuid>', data: {...} }, (ack) => ...)
// ack: { ok: true, data } | { ok: false, error: { code, message } }
```

**Server → client** events: `{ v: 1, matchId?, stateVersion?, ts, data }`

## Client events

| Event | data | Ack data | Notes |
|---|---|---|---|
| `match:join` | `{ matchId }` | `MatchSnapshot` | Joins the match room, marks the seat connected (and takes control back from a bot if allowed). |
| `match:reconnect` | `{ matchId, lastVersion }` | `MatchSnapshot` | Full authoritative resync. Use after a reconnect or a `STALE_STATE` error. |
| `match:ready` | `{ matchId }` | `{ ready }` | The match starts early once every human is ready. |
| `dice:roll` | `{ matchId, stateVersion }` | `{ value, legalMoves[] }` or `{ duplicate: true }` | The server rolls (CSPRNG). |
| `token:move` | `{ matchId, stateVersion, tokenIndex }` | `{ ok }` | Validated by the engine. |
| `match:leave` | `{ matchId }` | `{ left }` | Forfeits the match. The entry fee is not refunded. |
| `chat:send` | `{ matchId, presetId }` | `{ sent }` | Preset quick-chat only (moderation-safe). |
| `player:heartbeat` | — | `{ serverTime }` | Every 20 s, keeps presence fresh. |

Common error codes: `NOT_YOUR_TURN`, `ILLEGAL_MOVE`, `INVALID_PHASE`, `STALE_STATE` (details include `currentVersion`; resync), `MATCH_NOT_ACTIVE`, `SEAT_BOT_CONTROLLED`, `RATE_LIMITED`, `BUSY`, `FORBIDDEN`, `NOT_FOUND`.

A replayed `actionId` is never applied twice. The ack returns `{ duplicate: true }`.

## Server events

| Event | data |
|---|---|
| `auth:success` | `{ userId, serverTime, activeMatchId }` |
| `matchmaking:status` | `{ status: 'expired' \| 'failed', ticketId, message }` |
| `match:created` | `MatchSnapshot` (sent to each seated user) |
| `match:started` | `MatchSnapshot` |
| `game:events` | `{ events: GameEvent[], game: PublicGameState, turnDeadline, actionId }`. **The primary stream**: apply the events in order, then adopt `game`. |
| `dice:result` / `token:moved` / `token:captured` / `turn:changed` | Single events, mirrored from `game:events`, for lightweight clients. |
| `player:disconnected` | `{ seat }` (the seat stays; its turns time out until the player returns) |
| `player:reconnected` | `{ seat }` |
| `player:timeout` | `{ seat, missedTurns, maxMissedTurns }`: the turn was lost, nothing was played for the player. `missedTurns` counts the whole match |
| `player:forfeited` | `{ seat, reason: 'missed_turns' \| 'left' \| 'no_show' }`; a player who is out may keep watching |
| `match:completed` | `{ winnerSeat, rankings[], rewards[{seat,amount}], reason }` (also sent to each player's personal room) |
| `match:cancelled` | `{ reason }` (entry holds released) |
| `wallet:updated` | `{ available, reserved, lifetimeEarned, lifetimeSpent }` |
| `notification:new` | `{ id, type, title, body, data, createdAt }` |
| `chat:message` | `{ seat, presetId, text }` |

`GameEvent` types: `dice_rolled`, `no_moves`, `turn_forfeited`, `token_moved` (with `path`), `token_captured`, `token_finished`, `extra_turn`, `turn_changed`, `turn_skipped`, `player_finished`, `player_forfeited`, `game_over`.

## Ordering and versions

Every accepted transition increments `stateVersion`, and events carry the version they produced. Clients ignore anything older than what they already have, and send their current version with each action. The server rejects mismatches with `STALE_STATE`, so a delayed or duplicated tap can never act on an outdated board.
