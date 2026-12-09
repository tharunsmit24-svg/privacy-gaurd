# Privacy data map

This map describes the implementation. It is not a legal opinion or a compliance claim. Obtain qualified privacy and legal review before public use, including under applicable Indian law.

## What is collected

| Category | Where it lives | Why |
| --- | --- | --- |
| Account email | Encrypted (`users.emailCipher`), keyed lookup HMAC, masked display value | Login, verification, security notices, authenticated links |
| Password | scrypt hash only | Authentication |
| Session data | Token hash, timestamps, coarse IP/user-agent | Session security and revocation |
| Monitored email/phone | AES-256-GCM ciphertext, HMAC lookup, masked value | Consent-based exposure checks |
| Verification challenges | HMAC digests, expiry, attempts | Prove ownership; recovery |
| Consent records | Identity, purpose, provider scope, policy version, timestamps | Demonstrate and enforce permission |
| Scan metadata | Provider, status, timestamps, coverage, safe error code | Job state and honest reporting |
| Findings | Source label, data categories, match status, severity, masked identity | Explain exposure without storing leaked rows |
| Removal cases | Draft text, content hash, approval, receipt, state events | Accountability and verification |
| Verification evidence | Evidence type, method, result, scope, reference | Distinguish reported from verified |
| Monitoring schedules | Cadence, next/last run, pause reason | Recurring consent-based checks |
| Jobs | IDs, state, leases, attempts | Durable processing |
| Notifications | Safe title/message, event key, read state | Alerts without sensitive payloads |
| Audit events | Actor ID, event type, target, outcome, request ID | Minimal security evidence |
| Demo source records | Fictional fixtures owned per account | Safe end-to-end demonstration |

## What is never collected or stored

- Raw leaked database rows, passwords from breaches, card numbers or financial documents.
- Government ID numbers, biometric data, precise location or contact lists.
- Other people's identifiers. Every scan is bound to an identity the account verified and consented to check.
- Session tokens in plaintext (only hashes), encryption keys in the database, or secrets in browser storage.
- Raw provider payloads or AI prompts/responses in the database.

## Purposes and consent

| Purpose | Scope | Revocable |
| --- | --- | --- |
| `manual_scan` | One provider, one identity | Yes |
| `recurring_monitor` | Recurring checks for one identity | Yes — pauses the schedule |
| `external_ai` | Redacted metadata to the configured AI provider | Yes |
| `removal_submission` | Approved payload to the removal channel | Yes |
| `email_notifications` | Optional email alerts | Yes, via settings/consent |

Consent records store the policy version and grant/revoke timestamps. Revocation immediately blocks queued and future external work.

## Processors

| Processor | Data shared | When |
| --- | --- | --- |
| HIBP | Verified email address | Only if `BREACH_PROVIDER=hibp`, key configured, live enabled, and the user consented to the HIBP scope |
| OpenAI | Redacted categories, source label, date, severity, match status, redacted question | Only if AI configured and the user opted in to `external_ai` |
| SMTP provider | Account/identity email, generic message text | Only when SMTP is configured |
| SMS provider | Nothing | No adapter is implemented |
| Hosting/database provider | All stored records | After an operator deploys; not part of this repository |

The demo source runs in-process. It makes no network request.

## Retention (product defaults, configurable)

| Data | Default |
| --- | --- |
| Sessions | 7-day absolute, idle timeout; TTL plus application pruning |
| OTP/recovery challenges | 10–30 minutes; TTL (Date-typed) plus application pruning |
| Findings, removals, consent | Retained while the user keeps the account; user can delete |
| Terminal jobs (completed/failed) | 30 days (`JOB_RETENTION_DAYS`) |
| Notifications | 180 days (`NOTIFICATION_RETENTION_DAYS`) |
| Audit events | 90 days (TTL plus pruning) |
| Encrypted backups | Operator policy, for example 30 days |
| Demo records | Until reset or account deletion |

Do not rely on TTL deletion for access control; session expiry is checked explicitly on every request. The worker runs `pruneExpiredData` at most once per `PRUNE_INTERVAL_HOURS`, which also covers the file store and legacy ISO-string dates that Mongo TTL cannot expire. `npm run prune` applies the same policy manually.

## Export and deletion

- `GET /api/privacy/export` returns the user's own account, masked identities, findings, scans, removals, events, evidence, consents, monitoring and notifications as JSON. It contains no password hash, token hash, ciphertext or key.
- `POST /api/privacy/account-delete` requires the password and the phrase `DELETE MY ACCOUNT`, revokes all sessions, and deletes the user's identities, consents, findings, scans, removals, events, evidence, schedules, jobs, notifications, synthetic records and legacy workspace. A minimal audit event without personal data is retained.
- Deletion covers PrivacyGuard records. It cannot delete copies held by providers, third parties or criminal actors, and backup copies expire on the backup retention schedule. The UI states this before deletion.

## Security of stored data

- Identity values and the account email are encrypted with AES-256-GCM using keys outside the database.
- Lookup uses a separate HMAC key scoped per user and purpose.
- Browser responses contain masked values; API responses are `no-store`.
- Database access should be restricted to a least-privilege application user on a private network.

## User-facing honesty

- A scan covers only the sources that responded.
- A breach record is historical evidence, not proof of current publication or account takeover.
- Provider-reported removal is distinguished from independently verified removal.
- A negative result is not a guarantee of privacy, and removal from one source is not universal deletion.
