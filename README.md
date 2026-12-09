# PrivacyGuard

**AI-assisted dark-web exposure review and personal-data remediation — an educational full-stack project.**

PrivacyGuard helps a person verify an identity they own, consent to a check against an approved source, review what was found with honest confidence and severity labels, take protective action, and — only where an authorised channel exists — create, approve and verify a removal request.

It is not a dark-web search engine and it cannot delete data from criminal forums, breached servers or copies it does not control. The removal workflow is demonstrated end-to-end against an **app-owned, synthetic source**; every screen says so.

---

## Current status

| Area | Status |
| --- | --- |
| Phase 3 — MongoDB/file store, accounts, sessions, verification, encrypted identities, consent | Implemented and tested |
| Phase 4 — deterministic risk engine, rules guidance, opt-in OpenAI adapter | Implemented; AI path is configuration-gated |
| Phase 5 — consent-bound scans, durable jobs, synthetic provider, HIBP adapter | Implemented; HIBP requires a paid key |
| Phase 6 — removal state machine, verified demo deletion, monitoring schedules, in-app alerts | Implemented and tested |
| Phase 7 — hardening, export/deletion, retention, backup/restore, Docker, CI, docs | Implemented; public production gates remain |

**Verified on this machine (8 Dec 2026):** `npm test` → 34 pass, 0 fail, 3 Mongo-gated skips; `RUN_MONGO_TESTS=1 npm run test:mongo` → 20/20 against embedded MongoDB 7.0.24 (including backup/restore); production build succeeds; production dependency audit is clean. The browser workflow was exercised end to end (register → demo identity → scan → guidance → removal approval → submit → verification → re-scan). Docker, CI execution, SMTP, HIBP, OpenAI, SMS and mobile/a11y checks were **not** run here. Details: [docs/testing.md](docs/testing.md).

---

## Stack

- React 19 + Vite 6 (single-page app, hash routing, no client router dependency)
- Express 5, Helmet, express-rate-limit
- MongoDB 6 native driver as the primary store
- A durable JSON file store fallback for local development when MongoDB is not running
- `scrypt` (N=32768, r=8, p=1) password hashing, opaque session cookies
- AES-256-GCM identity encryption with a separate HMAC-SHA256 lookup key
- Durable Mongo-backed job queue with leases, retries and a monitoring scheduler
- Deterministic risk rubric and versioned rules guidance; optional OpenAI adapter

Node.js **20.19 or newer** is required. Node 22 LTS is recommended and is what CI and the container use.

---

## Quick start (Windows)

From PowerShell or Git Bash:

```bash
cd C:\Users\Tharun\Desktop\P1
npm install
# Optional: copy the documented defaults. The app also runs without .env.
# PowerShell: Copy-Item .env.example .env
# Git Bash:   cp .env.example .env
npm test
npm run build
```

Then run the API and the front end in two terminals:

```bash
# Terminal 1 — API + inline worker
npm run server

# Terminal 2 — Vite
npm run dev
```

Open the URL Vite prints (normally **http://localhost:5173**). The API listens on **http://127.0.0.1:3001** and Vite proxies `/api` to it. Health check: `http://127.0.0.1:3001/api/health`.

> Use one consistent browser hostname (`localhost` **or** `127.0.0.1`). Origin checks and session cookies are bound to the configured origin.

### MongoDB (primary store)

MongoDB is optional for a local demo but is the intended store.

1. Install MongoDB Community Server for Windows: <https://www.mongodb.com/try/download/community>
2. It normally installs as a Windows service. Check and start it from an elevated terminal:
   ```powershell
   Get-Service MongoDB
   Start-Service MongoDB
   ```
3. Confirm the default URI `mongodb://127.0.0.1:27017` is reachable, then start the app. Settings → System status shows `mongodb` when it is connected.

If MongoDB is unavailable in development, the API logs a warning and uses `data/privacyguard.json`. The app labels this in Settings. **Do not use the file store for anything beyond local demonstration** (it is single-writer and not designed for multiple processes).

To force a store: `STORE_DRIVER=mongodb` (fail if unavailable) or `STORE_DRIVER=file`.

### Development secrets

On first development start, PrivacyGuard generates four 32-byte secrets into `data/dev-keys.json` (gitignored, mode 0600) so encrypted identities survive restarts:

- `IDENTITY_ENCRYPTION_KEY`
- `IDENTITY_HMAC_KEY`
- `OTP_SECRET`
- `CSRF_SECRET`

Generate your own at any time (never commit or share the output):

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Production **refuses to start** without all four keys, `COOKIE_SECURE=true`, an `https://` `APP_ORIGIN`, and a non-local MongoDB URI.

---

## Environment configuration

Copy `.env.example` to `.env`. Every variable is optional for demo mode.

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` enables fail-closed configuration |
| `APP_ORIGIN` | `http://localhost:5173` | Allowed browser origin and email links |
| `HOST` / `PORT` | `127.0.0.1` / `3001` | API bind address (an ambient `PORT=0` is treated as unset) |
| `MONGODB_URI` / `MONGODB_DB` | `mongodb://127.0.0.1:27017` / `privacyguard` | Primary store; production rejects localhost |
| `MONGODB_MAX_POOL_SIZE` | `20` | Mongo connection pool per process |
| `STORE_DRIVER` | empty | `file` or `mongodb` to override auto-detection; production rejects `file` |
| `SHUTDOWN_TIMEOUT_MS` | `12000` | Bounded graceful shutdown |
| `LOG_REQUESTS` | `false` (true in production) | Structured JSON access logs |
| `JOB_RETENTION_DAYS` / `NOTIFICATION_RETENTION_DAYS` | `30` / `180` | Retention for terminal jobs and alerts |
| `PRUNE_INTERVAL_HOURS` | `24` | How often the worker prunes |
| `COOKIE_SECURE` | `false` (true in production) | Secure session cookie |
| `SESSION_TTL_HOURS` | `168` | Absolute session lifetime |
| `IDENTITY_ENCRYPTION_KEY`, `IDENTITY_HMAC_KEY`, `OTP_SECRET`, `CSRF_SECRET` | generated in dev | 32-byte base64 secrets |
| `AI_PROVIDER` | `rules` | `rules` or `openai` |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | empty | External AI guidance |
| `AI_MAX_REQUESTS_PER_USER_DAY` | `20` | Per-account daily AI budget |
| `BREACH_PROVIDER` | `mock` | `mock` or `hibp` |
| `HIBP_API_KEY`, `HIBP_USER_AGENT` | empty | HIBP email breach lookup |
| `LIVE_SCAN_ENABLED` | `false` | Explicit switch for live provider calls |
| `PHONE_VERIFICATION_PROVIDER` | `disabled` | No SMS adapter is implemented |
| `REMOVAL_PROVIDER` | `mock` | `mock` or `manual` |
| `MONITORING_ENABLED` | `true` | Scheduler availability |
| `INLINE_WORKER` | `true` in development | Run the job worker inside the API process |
| `WORKER_POLL_MS` | `1500` | Worker poll interval |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | empty | Account/identity email; production requires `SMTP_HOST` and `SMTP_FROM` |
| `EMAIL_NOTIFICATIONS_ENABLED` | `false` | Requires SMTP |

Never put secrets in `VITE_*` variables — Vite exposes them to the browser.

### Email in development

Without SMTP, verification codes and reset links are written to **`data/dev-mail.log`** (gitignored, never served by the API or returned to the browser). This is a local development mail catcher, not a simulated delivery claim. With SMTP configured, Nodemailer sends normally.

### Running a separate worker

```bash
# .env
INLINE_WORKER=false
```

```bash
npm run worker   # separate process, same database and keys
```

Separate API and worker processes **must share the same encryption keys and Mongo database**. The file store is not safe for two writer processes.

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite front end on 127.0.0.1 |
| `npm run server` / `npm start` | Express API (+ inline worker in development) |
| `npm run worker` | Durable job worker and scheduler |
| `npm run build` | Production front-end build to `dist/` |
| `npm test` | All Node test files |
| `npm run test:unit` | Security, risk and removal-state tests |
| `npm run test:integration` | Two-account HTTP integration test |
| `npm run migrate` | Create/verify indexes and print collection counts (idempotent) |
| `npm run backup` | Logical EJSON backup of every collection to `backups/` (restrict access) |
| `npm run restore -- --file=... --confirm=RESTORE` | Restore into an empty database (or `--force` to replace) |
| `npm run prune` | Apply retention to sessions, challenges, audit, old jobs and alerts |
| `npm run seed` | Create a demo account; requires `DEMO_SEED_EMAIL` and `DEMO_SEED_PASSWORD` (never printed) |
| `npm run test:mongo` | Full integration suite against MongoDB: `RUN_MONGO_TESTS=1 npm run test:mongo` (embedded binary) or set `TEST_MONGODB_URI` |

There is no lint script; do not add one to the docs until it exists.

---

## Data operations (deployment)

```bash
npm run migrate
npm run backup -- --out=backups/before-release.json
# Restore into an empty database, or replace with --force:
npm run restore -- --file=backups/before-release.json --confirm=RESTORE
npm run prune
```

Backups preserve BSON types (including the dates used by TTL indexes) and contain encrypted identities, password hashes and session hashes. Encrypt the file, restrict access, never commit it, and store the identity keys separately: a backup cannot be decrypted without the original keys.

Retention defaults: audit 90 days, terminal jobs 30 days, notifications 180 days, sessions and verification challenges by expiry. The worker prunes once per `PRUNE_INTERVAL_HOURS`; the file store gets the same cleanup because Mongo TTL options do not apply to it.

## Demo walkthrough

1. Create an account with a 12+ character password.
2. On Overview, choose **Create demo identity**. This creates a fictional email plus two synthetic records scoped to your account.
3. Open **Exposure scanner**, select the demo identity, review the provider, tick consent, and start the check.
4. Open **Exposed information**. The credential record is Critical (100) and explains why. Use **Explain this finding** for guidance from the rules engine (or AI if configured and consented).
5. Use **Create removal request**, edit the draft if you wish, then approve it with your password. Approval binds to the exact draft hash and expires after 15 minutes.
6. Submit, then **Verify at source**. The demo record is unpublished, a receipt is stored, and verification rechecks the exact record.
7. Run another check: the removed record is marked **Not observed in latest check** and its history remains.
8. Enable **Monitoring**, use **Check now**, and see persisted, deduplicated in-app alerts. Revoking consent pauses the schedule.
9. **Settings** shows consent history, supports export, demo reset, and reauthenticated account deletion.

The synthetic source never touches the network. No real leaked data is used or requested.

---

## What works without external credentials

- Account creation, login, sessions, CSRF, rate limits, lockout and email verification via the dev mail file
- Encrypted monitored identities, email ownership verification, masked display values
- Demo identities with synthetic records
- Consent records, revocation and consent-bound scans
- Durable scan jobs, deterministic risk scoring, findings, action checklists
- Removal draft → approval → submission → provider receipt → independent demo-source verification
- Monitoring schedules, scheduler ticks, deduplicated notifications
- Data export, demo reset, full account deletion
- Logical backup/restore, retention pruning, graceful shutdown, Mongo readiness
- Rules guidance and finding explanations

## External services required for live mode

| Capability | Requirement | Notes |
| --- | --- | --- |
| Live email breach checks | **HIBP API v3 key** (paid subscription) | Email only. Set `BREACH_PROVIDER=hibp`, `HIBP_API_KEY`, `LIVE_SCAN_ENABLED=true`. PrivacyGuard sends the verified email to HIBP; disclose this before consent. HIBP is breach intelligence, not dark-web monitoring or deletion. |
| External AI guidance | **OpenAI API key + supported model** | Set `AI_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`. Users must opt in to external AI; only redacted metadata is sent; invalid output falls back to rules. |
| Email delivery | **SMTP account** | Set the `SMTP_*` values. Without SMTP, dev mail is written locally. |
| Phone/SMS verification | **Not implemented** | No SMS adapter exists. Phone identities stay `pending`, cannot be scanned, and the UI says so. Do not claim otherwise. |
| Live removal | **No real connector** | Only the app-owned synthetic source supports automated removal. Other sources return escalation guidance. |
| Production email | **SMTP account** | Startup fails without `SMTP_HOST` and `SMTP_FROM`; no verification codes are written to disk in production. |
| Recurring production monitoring | Persistent worker + production scheduler | A local machine or sleeping free tier is not continuous monitoring. |

No live provider, subscription, deployment or data-removal confirmation is fabricated in this repository.

---

## Architecture at a glance

```
Browser (React, masked data only)
  │ same-origin /api, HttpOnly session cookie, custom CSRF header
Express API
  │ auth → ownership → consent → validation → limits
  │ encrypted identity vault (AES-256-GCM + HMAC index)
  │ scan/removal/monitoring services → durable jobs
  │ MongoDB (or local file store in development)
Worker / scheduler
  │ atomic leases, retries, consent rechecked before every provider call
  │ synthetic provider or configured HIBP adapter
  │ redacted findings → risk rubric → alerts
```

Key collections: `users`, `sessions`, `identities`, `consents`, `verificationChallenges`, `scans`, `findings`, `removals`, `removalEvents`, `verificationEvidence`, `monitorSubscriptions`, `jobs`, `notifications`, `demoSourceRecords`, `auditEvents`.

Full details: [docs/architecture.md](docs/architecture.md), [docs/api.md](docs/api.md), [docs/security.md](docs/security.md), [docs/privacy-data-map.md](docs/privacy-data-map.md), [docs/deployment.md](docs/deployment.md), [docs/testing.md](docs/testing.md). UI system: [DESIGN.md](DESIGN.md).

---

## Security summary

- scrypt password hashing with versioned parameters; corrupted hashes fail closed
- 32-byte opaque session tokens, only SHA-256 hashes stored; HttpOnly, SameSite=Strict, Path=/api, Secure configurable
- Session absolute and idle expiry checked on every request; logout and revoke-all supported
- Session-bound CSRF token plus `X-PrivacyGuard: 1` and Origin validation on mutations
- Account email encrypted at rest with a keyed unique login index
- Monitored identities encrypted with AES-256-GCM, random 96-bit IV, auth tag and AAD; HMAC index scoped per user; only masked values returned to the browser
- Every entity query is scoped to the authenticated `userId`; guessed IDs return 404
- OTPs are six digits, HMAC-bound to purpose/user/identity/expiry, stored only as digests, single use, 10-minute expiry, five attempts, 60-second resend cooldown
- Removal approval is bound to the draft hash, requires reauthentication, expires after 15 minutes, and transitions are enforced server-side
- Live capability is off by default and fails closed; AI output is schema-validated and treated as untrusted text
- No tokens or secrets in localStorage; API responses are `no-store`

Known gaps are listed in [docs/security.md](docs/security.md) — notably no MFA, no shared rate-limit store for multi-instance deployments, no SMS adapter, and no independent penetration test.

---

## Limitations and release gates

- **Demo profile is not production.** It runs on a local machine, with synthetic records.
- **Deletion is proven only for the synthetic demo source.** Removal from real third parties requires authorised channels and provider agreements.
- **A clean scan is not proof of privacy.** Coverage is limited to the sources that responded; failures are shown separately.
- **A breach record is not proof of current publication or account takeover.**
- **No legal-compliance claim.** Privacy, data-residency and legal review are prerequisites for public use.
- Public release additionally needs real provider authorisation, SMS adapter and verification, production secrets/KMS, an operator-tested restore on the target managed cluster, shared rate limiting, monitoring, incident response, and an independent security review.

---

## Repository layout

```
index.html, vite.config.js, package.json, package-lock.json
.env.example, README.md, DESIGN.md
docs/                     architecture, API, security, deployment, testing, data map
src/
  main.jsx, auth.jsx, style.css
  app/App.jsx             shell, hash routing, mode indicator, notifications
  components/ui.jsx       buttons, fields, panels, badges, modal, checklist
  lib/                    API client, formatting, data-loading hook
  pages/                  Overview, Identities, Scanner, Findings, Removals,
                          Assistant, Monitoring, Notifications, Settings
server/
  index.js, worker.js, app.js, context.js, config.js, db.js, security.js
  risk.js, guidance.js, jobs.js, mailer.js, providers.js, errors.js
  services/               auth, identities, consent, scans, removals, monitoring,
                          notifications, account, audit
  providers/              implemented in providers.js (mock synthetic + HIBP)
  scripts/                migrate, backup, restore, prune, seed-demo
  tests/                  security, risk, removal state, integration
Dockerfile, compose.yaml, .dockerignore, .github/workflows/ci.yml
```

`PrivacyGuard/` and `PrivacyGuard-Phase2/` are earlier extracted patch copies. They are left untouched; verify contents before deleting them.

---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| API exits on start | Read the first error: invalid key, production misconfiguration or occupied port |
| Browser shows “Origin rejected” | Open the app on the configured `APP_ORIGIN`; keep Vite and `APP_ORIGIN` on the same hostname |
| Scan stays queued | The job is durable. Start `npm run worker` or set `INLINE_WORKER=true` |
| No email code | Read `data/dev-mail.log` in development, or configure SMTP |
| Settings says `file` store | MongoDB is not running; start the service or set `MONGODB_URI` |
| Sessions lost after restart | Keys changed or `data/dev-keys.json` was deleted; encrypted data cannot be decrypted with a new key |
| `npm run build` fails | Use Node 20.19+ or 22 LTS; run `npm install` after pulling lockfile changes |
| Production refuses to start | It requires HTTPS `APP_ORIGIN`, `COOKIE_SECURE=true`, four keys, SMTP and a non-local Mongo URI |
| Restore refuses a non-empty database | Restore into an empty database, or re-run with `--force` after taking a backup |
| Backup/restore cannot decrypt identities | Use the same `IDENTITY_ENCRYPTION_KEY` and `IDENTITY_HMAC_KEY` that sealed the data |

---

Built for privacy, not surveillance. Do not enter real leaked data.
