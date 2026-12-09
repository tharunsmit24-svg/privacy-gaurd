# Security

This is an educational project, not an audited product. The controls below are implemented and covered by automated tests where noted. The gaps are real release blockers for a public deployment.

## Assets and trust boundaries

Assets: account credentials, session tokens, monitored identities, consent records, findings and removal evidence, provider/AI credentials, database access.

Boundaries:

1. Browser → API. No secrets in browser storage; the browser receives masked identities only.
2. API → database. Private connection; encryption keys live outside the database.
3. Worker → providers. Only allowlisted adapters; the decrypted identifier is handed over only inside the adapter and only after ownership, verification, consent and configuration checks.
4. API/worker → AI provider. Redacted category metadata only, opt-in, schema-validated output.
5. Operator → secrets. Environment variables; production fail-closed.

## Implemented controls

### Authentication and sessions

- scrypt N=32768, r=8, p=1, 16-byte salt, 64-byte key, versioned format. Malformed stored hashes fail closed before `timingSafeEqual`.
- 12–256 byte password policy; common-password blocklist; pasting allowed.
- Opaque 32-byte session token; only SHA-256 hash stored. Cookie is HttpOnly, SameSite=Strict, Path=/api, Secure when configured.
- Absolute TTL and idle timeout checked on each request; logout revokes; revoke-all and password reset revoke sessions.
- Account lockout after eight failed logins for 15 minutes; generic login failure message; dummy hash verification for unknown accounts to reduce timing differences.
- No JWT, no token in localStorage, no token in URLs.

### CSRF and origin

- All mutations require `X-PrivacyGuard: 1`.
- Authenticated mutations require a session-bound HMAC CSRF token from `/auth/me`.
- An `Origin` header, when present, must match the configured app origin.
- SameSite=Strict provides a second layer. No CORS allowlist is enabled.

### Identity protection

- AES-256-GCM with a random 96-bit IV, auth tag and AAD binding user ID, identity ID, type and key version.
- Separate HMAC-SHA256 key for lookup; HMAC input includes purpose, user scope and normalized value. No plain SHA-256 of phone numbers.
- Account email is also encrypted, with a keyed unique lookup index for login.
- The browser receives only `maskedValue`. Export excludes ciphertext, hashes and tokens.
- Key rotation is not implemented; the key version is stored so a migration can be written. Rotating keys without re-encryption makes old records unreadable.

### Authorization

- `userId` always comes from the session, never from the body.
- Every identity, finding, scan, removal, consent, schedule, notification and export is queried with `userId` in the filter.
- Invalid or foreign UUIDs return a generic 404.
- The integration test attempts cross-account reads, deletion, scanning and removal creation and expects 404.

### One-time codes and recovery

- Six-digit codes from `crypto.randomInt`; HMAC-bound to purpose, user, identity and expiry; only the digest is stored.
- 10-minute expiry, five attempts, 60-second resend cooldown, previous challenges invalidated, single use.
- Recovery tokens are 32 random bytes, stored only as a lookup hash plus HMAC digest, expire in 30 minutes, are single use, and revoke all sessions on use.
- No code is returned to the browser or written to application logs. Development without SMTP writes mail to a gitignored local file.

### Removal integrity

- Server-enforced transition table; invalid transitions return 409.
- Approval requires the current content version and hash plus the account password.
- Approval older than 15 minutes cannot be submitted.
- Submission consent is recorded and checked again at submit time.
- Provider success is not independent verification; only the exact-record recheck sets `verified_removed`.
- Duplicate submissions are idempotent and cannot create a second active case.

### Live capability and AI

- Live scan and live removal are off by default. HIBP requires both a configured key and `LIVE_SCAN_ENABLED=true`.
- HIBP errors map to stable codes; redirects are refused; a 10-second timeout applies.
- AI is off by default; users must opt in via a consent record; per-account daily budget; timeout; strict JSON schema; output validated and length-bounded; only allowlisted action IDs; fallback to rules on any failure.
- Questions containing obvious emails, phone numbers, long digit strings or secrets are forced to rules-only and never sent externally.

### Platform hardening

- Helmet: CSP (`script-src 'self'`), no framing, no-referrer, nosniff.
- JSON body limit 24KB; global and auth/OTP rate limits; safe error shape without stacks.
- No request body or identifier logging; audit events contain actor, action, target and outcome only, with a 90-day TTL.
- Production startup refuses: insecure cookie, non-HTTPS origin, missing keys, localhost MongoDB.
- Secret scan hygiene: `.env`, `data/`, dev keys and mail logs are gitignored.

## Verified negative tests

- Invalid login is generic.
- OTP wrong code, replay, cooldown and expiry paths.
- CSRF header missing, CSRF token missing, foreign Origin rejected.
- Cross-account finding read, identity deletion, scan creation and removal creation → 404.
- Unverified identity scan → 403.
- Scan without consent → 403.
- Removal approval with stale version, wrong password and stale content → 400/409.
- Account deletion without the exact phrase or password → 400.
- Session invalidation after logout and after password reset.
- Export contains no password hash, ciphertext or token hash.
- Scan stays pending until a worker runs; no fake completion.

## Known gaps and production blockers

1. **No MFA.** Not implemented; do not advertise it.
2. **Rate limiting is in-memory per process.** A multi-instance deployment needs a shared store (for example Redis) or edge rate limiting.
3. **No SMS verification adapter.** Phone identities remain pending and cannot be scanned.
4. **No real removal connector.** Only the synthetic source can be deleted.
5. **No independent security review or penetration test.** The negative tests above are not a substitute.
6. **No key rotation implementation.** Plan a re-encryption migration before rotating.
7. **Backup retention and deletion are operator responsibilities.** Application retention is enforced by Mongo TTL plus the worker prune (sessions, challenges, audit events, terminal jobs, notifications); encrypted backup copies expire only under the storage provider's policy.
8. **No account recovery MFA fallback.** Recovery relies on email ownership.
9. **File store is not multi-writer.** Use MongoDB for any multi-process setup.
10. **Legal/privacy review is outstanding.** Encryption alone is not compliance.
11. **No production observability stack.** Health/readiness exist; metrics, alerting and queue dashboards do not.

## Incident checklist (documented, not automated)

1. Disable live scans/removals with configuration flags.
2. Revoke sessions for affected accounts and rotate provider/AI keys.
3. Preserve minimal audit events; do not copy raw leaked data.
4. Assess scope and notify as required by applicable law.
5. Restore from an encrypted backup only after verifying integrity.
6. Record the timeline and remediation in the project log.
