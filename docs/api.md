# API reference

Base: `/api`. JSON unless noted. Dates are ISO 8601 UTC. IDs are UUID strings.

## Conventions

- Session cookie `pg_session`: HttpOnly, SameSite=Strict, Path=/api, `Secure` when configured.
- Every mutation (`POST`, `PUT`, `PATCH`, `DELETE`) requires `X-PrivacyGuard: 1`.
- Authenticated mutations also require `X-PrivacyGuard-Token` with the value returned by `/auth/me` or login/register.
- If an `Origin` header is present it must match `APP_ORIGIN` (plus localhost variants in development).
- Errors: `{ "error": { "code": "...", "message": "...", "requestId": "..." } }`.
- Status codes: 200 read/update, 201 created, 202 queued, 204 no content, 400 invalid, 401 unauthenticated, 403 consent/permission/CSRF, 404 not found or not owned, 409 state conflict, 413 payload, 429 throttled, 500 safe failure, 503 unavailable.
- API responses are `Cache-Control: no-store`.

## Public

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | `{status, mode, database, version}` |
| GET | `/ready` | Store connectivity; `503` when unavailable |

## Authentication

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| POST | `/auth/register` | `{email,password}` | 201, sets session, returns `{user,csrfToken,sessionExpiresAt}` |
| POST | `/auth/login` | `{email,password}` | Generic 401 on failure; lockout after 8 failures |
| POST | `/auth/logout` | — | 204, revokes current session |
| GET | `/auth/me` | — | `{user,csrfToken}` |
| POST | `/auth/send-code` | — | Account email OTP; 60s cooldown |
| POST | `/auth/verify-email` | `{code}` | Single use, 10 minutes, five attempts |
| POST | `/auth/forgot-password` | `{email}` | Generic response regardless of account existence |
| POST | `/auth/reset-password` | `{token,password}` | One-time token, revokes all sessions |
| POST | `/auth/change-password` | `{currentPassword,newPassword}` | Revokes other sessions |
| POST | `/auth/revoke-sessions` | — | Revokes every other session |

## Identities

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/identities` | — | Masked values only |
| POST | `/identities` | `{type:'email'\|'phone',value}` | 201; email sends a code; phone stays pending (no SMS adapter) |
| POST | `/identities/demo` | `{type}` | 201; synthetic identity + fixtures |
| POST | `/identities/:id/send-code` | — | Email identities only |
| POST | `/identities/:id/verify` | `{code}` | Marks verified |
| DELETE | `/identities/:id` | — | Soft-deletes, revokes consent, cancels jobs |
| POST | `/identities/:id/simulate-exposure` | — | Demo only; creates a fictional published record |

## Consent

| Method | Path | Body |
| --- | --- | --- |
| GET | `/consents` | — |
| POST | `/consents` | `{identityId?,purpose,providerScope}` |
| DELETE | `/consents/:id` | — (revokes; pauses monitoring) |

Purposes: `manual_scan`, `recurring_monitor`, `external_ai`, `removal_submission`, `email_notifications`.

## Providers, scans, findings

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/providers` | — | Capabilities and configured status; never keys |
| GET | `/dashboard` | — | Scoped counts, priority findings, recent scans, monitoring |
| POST | `/scans` | `{identityId,providerIds?}`; optional `Idempotency-Key` | 202 `{scan}`; 409 if active |
| GET | `/scans` | `?limit` | Recent scans |
| GET | `/scans/:id` | — | Stored status and provider results |
| POST | `/scans/:id/cancel` | — | Cancels queued work |
| GET | `/findings` | `?severity&identityId&mode&status&search` | Own findings only |
| GET | `/findings/:id` | — | 404 for another user |
| POST | `/findings/:id/explain` | `{question?}` | Structured guidance |
| PATCH | `/findings/:id/actions/:actionId` | `{done}` | User-completed checklist item |
| POST | `/guidance` | `{question,findingId?}` | Rules, or AI when configured and consented |

Finding DTO includes `severity`, `riskScore`, `severityRationale`, `matchStatus`, `matchMethod`, `sourceReliability`, `observationStatus`, `policyVersion`, `actions`, `completedActions`, `removalEligible`.

## Removal requests

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/removals` | — | Includes timeline and evidence |
| POST | `/removals` | `{findingId}` | 201 draft; 409 `REMOVAL_UNSUPPORTED` with escalation guidance |
| GET | `/removals/:id` | — | Own case only |
| PATCH | `/removals/:id/draft` | `{text,version}` | Clears approval |
| POST | `/removals/:id/approve` | `{version,contentHash,password}` | Binds approval, creates consent |
| POST | `/removals/:id/submit` | — | 15-minute approval window |
| POST | `/removals/:id/verify` | — | Queues an exact-record recheck |
| POST | `/removals/:id/cancel` | — | Draft/approved/queued only |

## Monitoring and notifications

| Method | Path | Body |
| --- | --- | --- |
| GET | `/monitoring` | — |
| PUT | `/monitoring/:identityId` | `{enabled,intervalHours}` (1–168) |
| POST | `/monitoring/:identityId/check` | — (requires recurring consent) |
| GET | `/notifications` | `?limit` → `{items,unread}` |
| PATCH | `/notifications/:id/read` | — |
| POST | `/notifications/read-all` | — |

## Settings and privacy

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| PATCH | `/settings` | `{timezone?,monitorDefault?,emailNotifications?}` | Email requires SMTP and a verified account email |
| GET | `/privacy/export` | — | JSON attachment; masked identities; no hashes or ciphertext |
| POST | `/privacy/account-delete` | `{password,confirmation:'DELETE MY ACCOUNT'}` | Cascades own records; keeps a minimal audit event |
| POST | `/demo/reset` | `{confirm:true}` | Recreates synthetic records and clears demo findings/cases |

## Legacy compatibility

| Method | Path | Behaviour |
| --- | --- | --- |
| POST | `/scan` | Requires auth; uses the first demo identity, grants demo-source manual consent, queues a scan, returns findings |
| DELETE | `/workspace` | Alias for the synthetic demo reset |

## Example scan response

```json
{
  "scan": {
    "id": "6a5d3a0e-2f4b-4f0e-9d1b-6a0f9c1d2e3f",
    "identityId": "0f2e...",
    "mode": "demo",
    "trigger": "manual",
    "status": "queued",
    "providers": [],
    "count": 0,
    "createdAt": "2026-12-08T09:30:00.000Z",
    "coverageNote": ""
  }
}
```
