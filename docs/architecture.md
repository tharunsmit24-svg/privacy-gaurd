# Architecture

## Shape

A modular monolith: one Express application plus an optional worker process, sharing services and the same database.

```
Browser (React + Vite, masked data only)
   │ same-origin /api · HttpOnly session cookie · X-PrivacyGuard + CSRF token
Express API (server/app.js)
   ├─ session auth, Origin/CSRF, validation, rate limits, safe errors
   ├─ services: auth, identities, consent, scans, removals, monitoring,
   │             notifications, account, audit
   ├─ security: scrypt, sessions, OTP, AES-256-GCM vault, HMAC lookup
   ├─ providers: synthetic demo source, HIBP adapter (config-gated)
   ├─ risk rubric + rules guidance + optional OpenAI adapter
   └─ durable jobs collection
Worker (server/worker.js or inline)
   ├─ atomic lease claim, retries with backoff, expired-lease reclaim
   ├─ scan handler: rechecks ownership/consent, calls provider, upserts findings
   ├─ removal handlers: mock source deletion, verification recheck
   └─ scheduler: due monitoring subscriptions → scan jobs
MongoDB (primary)  ·  data/privacyguard.json (development fallback)
```

The API never calls a provider synchronously. `POST /api/scans` stores a scan and a job, then returns `202`. The browser polls the stored scan state. Closing the browser does not lose work.

## Store abstraction

`server/db.js` exposes a small document-store interface (`insertOne`, `findOne`, `findMany`, `updateOne`, `findOneAndUpdate`, `deleteOne`, `deleteMany`, `countDocuments`, `createIndex`).

- MongoDB is used when reachable and is the only supported production store.
- If MongoDB is unavailable in development, a JSON file store at `data/privacyguard.json` is used with atomic rename persistence and in-process unique-index enforcement. It is labelled in Settings and must not be run with two processes.
- Identifiers are UUID strings, so both stores behave identically without ObjectId serialization.
- Date comparisons in the file store normalize `Date` to ISO strings.

## Data model

| Collection | Purpose | Notable indexes |
| --- | --- | --- |
| `users` | Encrypted login email, keyed lookup, password hash, verification, settings, AI usage | unique `emailLookupHmac` |
| `sessions` | Opaque token hash, expiry, revocation | unique `tokenHash`, TTL `expiresAt` |
| `identities` | Encrypted identifier, HMAC index, masked value, mode, verification | unique `(userId, type, lookupHmac, mode)` |
| `consents` | Per identity/provider/purpose grant with policy version | `(userId, identityId, purpose, providerScope)` |
| `verificationChallenges` | OTP digest or recovery token lookup, expiry, attempts | TTL `expiresAt` |
| `scans` | Mode, trigger, status, provider summaries, coverage | unique `(userId, idempotencyKey)` |
| `findings` | Safe metadata, match status, severity, observation status | unique `(userId, identityId, mode, provider, providerRecordKey)` |
| `removals` | Draft hash, approval, state, receipt | `(userId, findingId)` |
| `removalEvents` | Append-only state transitions | `(userId, requestId, createdAt)` |
| `verificationEvidence` | Independent recheck results | `(userId, requestId)` |
| `monitorSubscriptions` | Cadence, next run, last success, pause reason | unique `(userId, identityId)` |
| `jobs` | Durable work with lease, attempts, fence | unique `occurrenceKey`, `(status, runAt)` |
| `notifications` | Safe in-app alerts | unique `(userId, eventKey)` |
| `demoSourceRecords` | Synthetic records owned per account | unique `(userId, recordKey)` |
| `auditEvents` | Minimal security events, no PII | TTL 90 days |

## Scan lifecycle

1. `POST /api/scans` validates ownership, verification state, provider support, configuration and consent.
2. An active scan for the identity returns `409`; an idempotency key returns the existing scan.
3. A scan and a `scan` job are inserted. `202` is returned.
4. The worker claims the job atomically (`status=queued`, `runAt<=now`), increments `attempts` and `fence`, and sets a lease.
5. Before any provider call, the handler rechecks the user, identity, consent and provider configuration.
6. The provider receives the decrypted identifier only inside the adapter. The synthetic adapter queries only that user's records.
7. Normalized finding metadata is scored with the deterministic rubric and upserted with `firstSeenAt`/`lastSeenAt`.
8. Findings not returned by a successful provider are marked `not_observed`, never deleted.
9. Scan status becomes `completed`, `partial` or `failed` with a coverage note. Alerts are deduplicated by event key.
10. Expired leases are reclaimed; retries use capped exponential backoff with jitter.

## Removal lifecycle

`draft → approved → queued → submitted → acknowledged → provider_reported_removed → verified_removed`

Alternatives: `verification_unavailable`, `failed`, `cancelled`, `rejected`, `unsupported`, `manual_action_required`. Transitions are allowlisted in `server/services/removals.js` and revalidated against the stored status.

- The draft contains only a masked identity, source label, record key and data categories.
- Approval requires the exact version and content hash plus the account password, and grants a removal-submission consent record.
- Submission expires 15 minutes after approval.
- The synthetic source actually unpublishes the record and stores a receipt.
- Verification is a separate job that looks up the exact record and stores evidence (`absent` / `still-present`).
- Reappearance creates a new observation; history is never overwritten.

## Monitoring

- Enabling monitoring grants recurring-monitor consent and stores `nextRunAt`.
- The scheduler atomically claims due subscriptions by matching the previous `nextRunAt`, then enqueues a scan with a unique occurrence key.
- Consent and identity status are rechecked by the scan handler.
- Revoking consent pauses the schedule immediately; blocked states store a visible reason.
- `INLINE_WORKER=true` runs the worker in the API process for local demo; production should use `npm run worker` separately.

## Data lifecycle

Indexes are created idempotently at startup and by `npm run migrate`. TTL fields (`sessions.expiresAt`, `verificationChallenges.expiresAt`, `auditEvents.createdAt`) are stored as BSON Dates so Mongo TTL works. The worker also runs application-level retention (`pruneExpiredData`) for sessions, challenges, audit events, terminal jobs (30 days) and notifications (180 days), because the file store ignores TTL options. `npm run backup` writes a type-preserving EJSON dump and `npm run restore` rebuilds indexes into an empty target; backups contain encrypted values and hashes and need the original keys to be useful.

## Deliberate non-goals

- No direct Tor crawling, stolen dataset ingestion, criminal-market scraping, purchase of leaked data, or unsolicited contact.
- No mass lookups or reverse lookup of arbitrary people; every scan is bound to an identity the account verified and consented to check.
- No Python service, Redis, microservices or client-side database access.
- No claim that a deletion is universal. Only the exact source record is verified.

## Reversibility

- The file store can be deleted to reset a local demo (keys in `data/dev-keys.json` must be removed too).
- Migrations are index-only and idempotent; no destructive schema rewrite exists.
- The legacy Phase 2 `/api/scan` and `DELETE /api/workspace` routes now require authentication and operate on the user's demo identity.
