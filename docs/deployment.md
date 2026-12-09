# Deployment

Do not deploy publicly until the release gates in `README.md` and `docs/security.md` are closed. This document describes reproducible staging deployment and the production runbook; it does not claim that a public deployment has been performed.

**Verified in this environment:** production configuration/static-serving tests, the full HTTP integration suite against MongoDB 7.0.24, TTL index/date checks, and backup/restore. **Not verified here:** Docker/Compose and GitHub Actions, because Docker is not installed on this machine. Run the container job in CI and a Compose smoke test before relying on the image.

## Local (Windows)

```powershell
cd C:\Users\Tharun\Desktop\P1
npm ci
npm test
npm run build
# Terminal 1
npm run server
# Terminal 2
npm run dev
```

Open `http://localhost:5173`. Keep one hostname for both API access and the browser so cookies and Origin checks agree.

MongoDB service:

```powershell
Get-Service MongoDB
Start-Service MongoDB
```

If MongoDB is not running in development, the API falls back to `data/privacyguard.json` and says so. That fallback is single-writer only. Set `STORE_DRIVER=mongodb` to fail instead of falling back.

## Docker Compose (local staging)

Compose runs MongoDB, the API and a separate worker against the same database. It is an internal staging environment, not a production profile.

1. Create a local env file (never commit it):
   ```bash
   cp .env.example .env.compose
   ```
2. Generate four secrets and paste them into `.env.compose`:
   ```bash
   node -e "console.log('IDENTITY_ENCRYPTION_KEY='+require('node:crypto').randomBytes(32).toString('base64'))"
   node -e "console.log('IDENTITY_HMAC_KEY='+require('node:crypto').randomBytes(32).toString('base64'))"
   node -e "console.log('OTP_SECRET='+require('node:crypto').randomBytes(32).toString('base64'))"
   node -e "console.log('CSRF_SECRET='+require('node:crypto').randomBytes(32).toString('base64'))"
   ```
3. Start, passing the same env file for variable interpolation:
   ```bash
   docker compose --env-file .env.compose up --build
   ```
4. Open `http://localhost:8080`. The API is internal on `app:3001`; MongoDB is not published to the host.

`compose.yaml` sets `NODE_ENV=development` because it serves plain HTTP on localhost. Do not reuse that configuration for a public server.

Back up the Compose database to the host:

```bash
docker compose --env-file .env.compose exec -T app npm run backup -- --out=/app/backups/privacyguard.json
docker compose --env-file .env.compose cp app:/app/backups/privacyguard.json ./backups/
```

Stop and keep data: `docker compose down`. Remove local data: `docker compose down -v` (destructive).

## Production topology (after approval)

```
Browser ── HTTPS ── reverse proxy / platform TLS
                      │
                      ├── stateless Express container (serves dist + /api, same origin)
                      │       └── private managed MongoDB (TLS, least-privilege user)
                      └── worker container (same image, node server/worker.js)
                              └── allowlisted outbound provider calls
```

Use one origin for the app and `/api`. Do not enable permissive CORS. Terminate TLS at a trusted proxy and configure `TRUST_PROXY` only if that proxy topology is known.

### Required production settings

| Variable | Requirement |
| --- | --- |
| `NODE_ENV` | `production` |
| `APP_ORIGIN` | `https://` public origin, no trailing slash |
| `COOKIE_SECURE` | `true` |
| `MONGODB_URI` / `MONGODB_DB` | Managed cluster, restricted network, not localhost |
| `MONGODB_MAX_POOL_SIZE` | Start at 20; size against the cluster connection limit and replica count |
| `IDENTITY_ENCRYPTION_KEY`, `IDENTITY_HMAC_KEY`, `OTP_SECRET`, `CSRF_SECRET` | 32-byte base64 from a secret manager |
| `SMTP_HOST`, `SMTP_FROM` | Required; startup fails without a real mail transport |
| `LIVE_SCAN_ENABLED` | `false` until provider permission is confirmed |
| `LIVE_REMOVAL_ENABLED` | `false` |
| `INLINE_WORKER` | `true` only for a single all-in-one instance; prefer `false` + one worker |
| `AI_PROVIDER` | `rules` until AI review and budget approval |
| `LOG_REQUESTS` | `true` for structured access logs |

Startup fails closed if keys, cookies, origin, SMTP or the Mongo target are unsafe. The server never writes verification codes to disk in production.

### Release steps

1. Back up MongoDB and verify the backup can be restored to an isolated environment (`npm run backup`, then `npm run restore -- --file=... --confirm=RESTORE`).
2. Build the image from a clean checkout (`docker build`).
3. Run `npm ci`, `npm run build`, `npm test` in CI; require the checks. The Mongo CI job also runs the full integration suite against MongoDB 7.
4. Run `npm run migrate` as an explicit release step. It creates indexes (including TTL indexes) and does not rewrite documents.
5. Deploy the API and worker from the same image tag and commit SHA.
6. Confirm `/api/health` and `/api/ready`. Readiness pings the database on every call.
7. Exercise a synthetic demo account on the deployed origin: register, demo identity, scan, removal, verification, alert, export.
8. Verify cookies are `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/api`; check CSP and HSTS at the proxy.
9. Confirm no secrets appear in the image, bundle, logs or Git.
10. Confirm graceful shutdown: send `SIGTERM`; the API drains requests, stops the worker tick, closes Mongo and exits within `SHUTDOWN_TIMEOUT_MS`.

### Data operations

| Task | Command | Notes |
| --- | --- | --- |
| Index migration | `npm run migrate` | Idempotent; safe before each release |
| Logical backup | `npm run backup -- --out=backups/file.json` | EJSON preserves dates; contains encrypted data and hashes |
| Restore | `npm run restore -- --file=backups/file.json --confirm=RESTORE` | Refuses a non-empty target unless `--force` |
| Retention prune | `npm run prune` | Sessions, challenges, audit, old jobs and notifications |
| Seed demo account | `npm run seed` | Requires `DEMO_SEED_EMAIL` and `DEMO_SEED_PASSWORD` |

Backups contain encrypted identities plus password/session hashes. Encrypt the backup file, restrict access, never commit it, and keep key material separately. A restore is useless without the original `IDENTITY_ENCRYPTION_KEY` / `IDENTITY_HMAC_KEY` (and `OTP_SECRET` for outstanding codes).

Retention defaults: sessions expire by absolute/idle rules plus TTL, challenges by TTL, audit 90 days, terminal jobs 30 days, notifications 180 days. The worker runs the prune at most once per `PRUNE_INTERVAL_HOURS`; the file store also gets this cleanup because it ignores Mongo TTL options.

### Rollback

- Keep the previous image tag; redeploy both API and worker together.
- Index additions are backwards-compatible. No destructive migration exists in this release.
- Restore the database only if a data-integrity failure occurred, and document the chosen restore point.
- Disable live capabilities first (`LIVE_SCAN_ENABLED=false`, `LIVE_REMOVAL_ENABLED=false`, AI provider `rules`) before an incident rollback.

### Backups and retention

- Encrypted managed backups, restricted access, documented retention (for example 30 days).
- Test a restore to an isolated database before launch and after schema changes.
- Account deletion removes live records; backup copies expire under the provider’s retention policy. Say this plainly in the UI (it already does).
- Key material must be backed up separately from the database; losing it makes encrypted identities unrecoverable.

### Operational readiness (still required)

- Structured JSON access logs are implemented; an external aggregation/alerting layer is not.
- Metrics for API latency/errors, job lag, lease expiry, worker heartbeat, provider 429s and notification backlog are not implemented.
- Budget alerts for provider and AI spend.
- Incident runbook (`docs/security.md`) rehearsed by an owner.
- Shared rate limiting for multi-instance deployments (currently in-memory per process).

## Sample units and reverse proxy

`deploy/nginx.conf.example` terminates TLS, forwards the same origin to `127.0.0.1:3001`, sets HSTS and disables proxy buffering for `/api`. `deploy/privacyguard-api.service` and `deploy/privacyguard-worker.service` run both processes as an unprivileged user with `SIGTERM` graceful shutdown, `NoNewPrivileges`, a read-only system and a writable `backups/` path.

```bash
sudo useradd --system --home /opt/privacyguard --shell /usr/sbin/nologin privacyguard
sudo install -d -o privacyguard -g privacyguard /opt/privacyguard /opt/privacyguard/backups /etc/privacyguard
sudo cp deploy/privacyguard-*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now privacyguard-api privacyguard-worker
```

Place production secrets in `/etc/privacyguard/privacyguard.env` with mode `0600`; never in the repository.

## Static serving

In production Express serves `dist/` and falls back to `index.html` only for non-API GET requests that are not file paths. API 404s and missing assets stay 404. Hashed files under `/assets` are cached for one year with `immutable`; the HTML shell is `no-store`. Ensure the reverse proxy forwards `/api` to the app and does not cache API responses.
