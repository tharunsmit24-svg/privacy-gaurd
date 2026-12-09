# Testing

## Commands

```bash
npm test                 # all suites; Mongo suites skip unless enabled
npm run test:unit        # security, risk, removal state machine
npm run test:integration # full two-account HTTP flow on the file store
npm run build            # front-end production build

# Real MongoDB (embedded MongoDB 7 binary downloaded by mongodb-memory-server):
RUN_MONGO_TESTS=1 npm run test:mongo

# Or against a MongoDB you provide (CI uses mongo:7):
TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm run test:mongo
```

`npm test` runs every file under `server/tests/`. The integration harness creates a temporary data directory, boots the real Express app on an ephemeral loopback port, injects a test mail adapter and drives the API with `fetch`. It never calls an external provider. With `TEST_MONGODB_URI` set, the same suite runs against MongoDB instead of the file store.

## Coverage

### `security.test.js`

- Password policy: minimum length, common passwords, repeated characters, maximum bytes.
- scrypt verification: correct password, wrong password, malformed hash, tampered key, truncated salt.
- OTP digests bound to purpose, user, identity, code and expiry; constant-time comparison.
- AES-256-GCM vault: round trip, tampered ciphertext, wrong AAD context, unsupported key version.
- HMAC lookup differs per user; masked email/phone; normalization including malformed inputs.
- Session-bound CSRF token determinism.

### `risk.test.js`

- Severity boundaries at 29/30, 59/60 and 79/80.
- Single-class scoring, combination increments, identity-combination increment, cap at 100.
- Unknown classes return `unassessed` rather than a fabricated low score.
- Action mapping and priority ordering; no credential actions for a phone-only finding.

### `removal.test.js`

- Only documented transitions are allowed; terminal states reject further movement.
- Every status is present in the transition table.
- Draft hashes are stable and content-bound.

### `integration.test.js`

1. Health and readiness report the configured store (file or MongoDB).
2. Session auth, CSRF header/token enforcement, foreign Origin rejection.
3. Generic invalid login and unauthenticated API refusal.
4. Account email OTP: send, cooldown, wrong code, correct code, replay rejection.
5. MongoDB stores session/challenge expiry and audit time as BSON Dates and creates all three TTL indexes (Mongo-only subtest).
6. Account email added as a verified identity; raw value not returned.
7. Demo identity creation seeds exactly two synthetic records for the owner.
8. Phone identity stays pending; scanner refuses it; provider capabilities are disclosed.
9. Scan requires consent; creates a queued job; duplicate scan is blocked; job completes with two scored findings.
10. Cross-account finding read, identity deletion, scan and removal creation are 404.
11. Guidance is deterministic, finding-aware and rejects empty questions; action completion persists.
12. Removal draft, edit/version bump, stale approval, wrong password, approval, submission, provider receipt, verification, exact demo record removed.
13. Re-scan marks the removed record `not_observed` and keeps history.
14. Monitoring enable, check-now, persisted alert, consent revocation pauses the schedule.
15. Password recovery token from the mail adapter, single use, old session revoked, new login works.
16. Export contains masked identities and no password hash, ciphertext or token hash.
17. Logout revokes; account deletion requires reauthentication and leaves zero owned rows in all 13 user-scoped collections.

### `production.test.js`

- Production refuses localhost MongoDB, HTTP origin, missing identity key, `STORE_DRIVER=file`, and missing SMTP.
- Production config loads with HTTPS origin, secure cookies, keys, SMTP and a remote Mongo URI.
- The built SPA shell is served with `no-store`, CSP and no `X-Powered-By`.
- Hashed `/assets/*` are served with `max-age=31536000, immutable`.
- `/api/ready` pings the store.
- Registration sets a `Secure; HttpOnly; SameSite=Strict; Path=/api` session cookie.
- Unknown SPA paths return the shell; missing files do not.

### `mongo.test.js`

- Runs the entire `integration.test.js` suite against real MongoDB (embedded MongoDB 7.0.24 or `TEST_MONGODB_URI`).
- Skipped by default so `npm test` does not require a database or a 600 MB download.

### `data-ops.test.js` (Mongo-only)

- Creates BSON Date values and TTL indexes in a real database.
- Writes an EJSON backup and verifies it reads back with dates preserved.
- Restores into an empty database, checks documents, dates and TTL indexes.
- Asserts a second restore into a non-empty database is refused.
- Asserts `--force`-equivalent replacement restores exactly one user.

### CLI checks performed

- `npm run backup -- --out=backups/verify.json` on the local file store: 44 documents, SHA-256 printed, no contents printed.
- `npm run prune` on the local file store: all retention counts reported, no errors.
- `npm run migrate`: indexes up to date, collection counts printed, credentials redacted from the URI.
- `npm run worker`: started as a separate process against the file store, then stopped.
- `npm run restore` CLI itself was not executed against the dev data; the restore function it wraps is covered by `data-ops.test.js`.

## Results actually observed

On 8 December 2026, on this machine (Windows, Node 20.18.0, npm 10.8.2):

- `npm test` → **37 test cases: 34 pass, 0 fail, 3 skipped** (the three Mongo-gated cases).
- `RUN_MONGO_TESTS=1 npm run test:mongo` → **20 tests, 20 pass, 0 fail** against embedded MongoDB 7.0.24, including all 18 integration subtests and the backup/restore round trip.
- `npm run build` → success: `dist/assets/index-*.js` 334.57 kB (99.29 kB gzip), CSS 34.69 kB (7.31 kB gzip).
- `npm audit --omit=dev` → **0 vulnerabilities** after upgrading Nodemailer to 10.6.4 and adding `bson` directly.
- Browser smoke test in the Freebuff preview at 1282×720 (before the final data-layer changes, UI unchanged):
  - split auth screen rendered; registration succeeded and the workspace shell loaded;
  - demo identity created and shown masked;
  - scanner kept start disabled until consent, then completed with 2 findings;
  - findings list and detail rendered severity 100/50, rationale, match method and actions;
  - “Explain this finding” returned rules guidance with the masked identity;
  - removal draft → password approval → submit → provider receipt → verify reached **Verified Removed**;
  - a later scan marked the removed record **Not Observed**;
  - no console exceptions remained after the React plugin fix.

## Not tested here

- A separately installed MongoDB service on this machine (the Mongo suite used an embedded MongoDB 7.0.24 binary, which is real MongoDB, not a mock).
- Docker image build and Docker Compose startup: Docker is not installed on this machine.
- GitHub Actions execution (workflow is committed but has not run here).
- SMTP delivery, HIBP, OpenAI and SMS: no credentials; no SMS adapter exists.
- Production server startup over TLS with a live managed MongoDB, and reverse-proxy HSTS.
- Mobile/tablet viewports, 200% zoom, screen reader, keyboard-only traversal and automated accessibility audits.
- Load/performance measurement; no latency claims are made.
- Backup/restore against a managed multi-node cluster, and key rotation.
- Graceful shutdown under a real orchestrator (the code path exists; only local process start/stop was exercised).

These remain release-gate checks, not completed work.

## CI

`.github/workflows/ci.yml` has three jobs on Node 22:

- **test:** `npm ci`, `npm run build`, `npm test` (file-store suites plus production checks).
- **mongo:** MongoDB 7 service container, unit tests, then `npm run test:mongo` (full integration against MongoDB plus backup/restore).
- **container:** `docker build -t privacyguard:ci .`

`MONGOMS_DISABLE_POSTINSTALL=1` prevents the CI jobs from downloading the embedded MongoDB binary; the Mongo job uses the service instead.

## Adding tests

- Put tests in `server/tests/*.test.js` and use `node:test` + `node:assert/strict`; no test framework dependency.
- For HTTP tests, build the app with `createContext` + `createApp`, listen on port 0, and use the injected mail adapter.
- Never point tests at a production database or a live provider. Use temporary data directories or a disposable test database.
