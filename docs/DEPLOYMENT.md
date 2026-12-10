# Deployment (no Docker)

Target: Ubuntu 22.04/24.04, Node 20 LTS, MySQL 8, Redis 7, Nginx, PM2.

## 1. Provision the server (once)

```bash
sudo DB_PASSWORD='a-strong-password' bash deploy/setup-server.sh
```

This script:
- installs the packages
- creates the `ludo` system user and `/var/www/ludo/{web,admin,uploads,well-known}`
- creates the database and a least-privilege DB user
- applies `deploy/mysql/ludo.cnf` (full durability, UTC)
- applies `deploy/redis/ludo-redis.conf`: **`maxmemory-policy noeviction`** (required by BullMQ) and AOF persistence
- enables UFW (SSH, HTTP and HTTPS only)
- registers PM2 to start on boot

## 2. Configure

```bash
sudo -iu ludo
git clone <repo> ludo-platform && cd ludo-platform
cp apps/backend/.env.example apps/backend/.env
```

Edit `.env`:
- `DB_SOCKET=/var/run/mysqld/mysqld.sock` and the DB credentials
- `JWT_SECRET` and `JWT_ADMIN_SECRET`: two different 48-byte random values (`openssl rand -base64 48`)
- `CORS_ORIGINS`: your HTTPS origin, e.g. `https://ludo.example.com`
- `TRUST_PROXY=true`
- `UPLOAD_DIR=/var/www/ludo/uploads`
- `GOOGLE_CLIENT_ID`: see "Google sign-in" below
- VAPID keys, if you want web push (`npx web-push generate-vapid-keys`)

Set the first super admin before seeding: `export SEED_ADMIN_EMAIL=you@company.com SEED_ADMIN_PASSWORD='…'`. Otherwise a random password is printed once.

### Google sign-in

1. Google Cloud Console → APIs & Services → OAuth consent screen: set the app name, logo and support email, and publish it.
2. Credentials → Create credentials → OAuth client ID → **Web application**.
3. Authorized JavaScript origins: `https://ludo.example.com` (and `http://localhost:5173` for development). No redirect URIs are needed; the button uses a popup.
4. Put the client id in `GOOGLE_CLIENT_ID`. The app reads it from `/config/public`, so the front end needs no rebuild.

The Android TWA runs the same web origin inside Chrome, so the same Web client id works there.

### Coin recharge (optional)

In the admin panel, **Game config → Coin recharge (UPI)**: set your UPI ID and payee name, then switch it on. Edit the packs under **Recharges → Packs**. Players pay from their UPI app and submit the UTR; approve each one under **Recharges** only after finding that UTR and amount in your bank/UPI statement. The Finance role has the `recharge.manage` permission.

## 3. Deploy

```bash
bash deploy/deploy.sh
```

The script runs these steps:
1. `npm ci`
2. Unit tests
3. Build: engine, backend (tsup bundles), player app (PWA) and admin
4. Migrations (`dist/migrate.js`)
5. Idempotent seed
6. Rsync the static builds
7. `pm2 startOrReload` (graceful)
8. Health checks

Re-run it for every release. Migrations are forward-only SQL files in `apps/backend/src/migrations`, and each new file is applied once.

## 4. Nginx and TLS

Everything runs on one domain: the game at `/`, the admin panel at `/admin` (build it with `export ADMIN_BASE=/admin/` before `deploy/deploy.sh`; by default it's built for its own subdomain), the API at `/api/v1`, and realtime at `/socket.io`. Point a DNS A record at the server, set `server_name` in `deploy/nginx/ludo.conf`, then:

```bash
sudo cp deploy/nginx/ludo.conf /etc/nginx/sites-available/ludo.conf
sudo ln -sf /etc/nginx/sites-available/ludo.conf /etc/nginx/sites-enabled/ludo.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d ludo.example.com --redirect
```

The file starts as plain HTTP; certbot adds the certificate, HTTPS and the HTTP→HTTPS redirect. Every name in it (upstreams, rate-limit zones, the upgrade map) is prefixed `ludo_`, so it can sit next to other sites on the same server.

The config:
- serves the PWA with correct caching (`/assets` immutable; `sw.js`, the manifest and HTML no-cache)
- proxies `/api` and upgrades `/socket.io` WebSockets to the socket gateways (ip_hash)
- serves the admin panel at `/admin` with `noindex` and an optional IP allow-list
- serves uploads without executing anything, and blocks dotfiles
- rate-limits sign-in endpoints

Set `CORS_ORIGINS` and `PUBLIC_API_URL` in `.env` to `https://<your domain>`.

## 5. Scaling

| Component | How |
|---|---|
| API | `API_INSTANCES=n` (PM2 cluster). Stateless. |
| Socket gateways | `SOCKET_INSTANCES=n`, ports from 4100 upward. Add each to the Nginx `ludo_socket` upstream. All match state lives in Redis; the Redis adapter fans out events. |
| Workers | `WORKER_INSTANCES=2` for redundancy. Jobs are idempotent and re-check DB/Redis state. Tune `WORKER_CONCURRENCY`. |
| MySQL | Increase `innodb_buffer_pool_size`; move to a dedicated host and set `DB_HOST` + `DB_SSL=true`; add read replicas for reports if needed. |
| Redis | A dedicated instance with enough memory (noeviction). Use Sentinel for HA. |

Plan capacity with `npm run loadtest -w @ludo/backend -- --players 200 --api https://staging… --ws https://staging…`, run against **staging**. Watch p95/p99 ack latency, MySQL CPU and lock waits, Redis ops/sec and memory, and worker queue depth.

## 6. Operations

- **Logs:** `pm2 logs`, `/var/log/ludo/*.log` (JSON via pino). Rotate with `pm2 install pm2-logrotate`.
- **Health:** `GET /ready` (API: MySQL + Redis), `GET :4100/health` (socket).
- **Backups:** nightly `mysqldump --single-transaction --routines ludo | gzip`, plus binlogs (7 days are kept) for point-in-time recovery. Redis data can be rebuilt (state is restored from MySQL snapshots and events), but keep AOF on.
- **Integrity:** the daily worker job logs `LEDGER INTEGRITY CHECK FAILED` if any transaction is unbalanced or a wallet differs from its ledger. Alert on that string. Live status is also on *Reports → Ledger integrity*.
- **Maintenance mode:** Admin → Game config → `platform.maintenance_mode`. New matches and logins are blocked; running matches finish.

## 7. Android TWA

1. Deploy the PWA over HTTPS. The manifest is portrait, fullscreen, with maskable icons.
2. `npm i -g @bubblewrap/cli`, then `bubblewrap init --manifest https://ludo.example.com/manifest.webmanifest`, or start from `deploy/twa/twa-manifest.json` (`orientation: portrait`, `display: fullscreen`).
3. `bubblewrap build`, then get the signing key fingerprint with `keytool -list -v -keystore android.keystore`.
4. Put the SHA-256 fingerprint in `deploy/twa/assetlinks.json` and copy it to `/var/www/ludo/well-known/assetlinks.json`. Nginx serves it at `/.well-known/assetlinks.json`. If you use Play App Signing, add the Play signing key fingerprint too.
5. Verify the link with `adb shell pm get-app-links com.example.ludoroyale`. The browser URL bar disappears once verification succeeds.

Orientation is locked portrait in the TWA (Android activity) and requested again in the app (`screen.orientation.lock`). Some devices and browsers ignore lock requests, so the layout is portrait-first and still usable if rotated.
