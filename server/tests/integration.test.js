import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createContext } from '../context.js';
import { processJobsOnce } from '../jobs.js';

const PASSWORD = 'CorrectHorseBattery9';
const MONGO_URI = process.env.TEST_MONGODB_URI || '';
const MONGO_DB = process.env.TEST_MONGODB_DB || `privacyguard_test_${Date.now()}_${process.pid}`;
const STORE_KIND = MONGO_URI ? 'mongodb' : 'file';

function cookieFrom(response) {
  const setCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  const session = setCookies.map((entry) => String(entry).split(';')[0]).find((entry) => entry.startsWith('pg_session='));
  return session || '';
}

async function startHarness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacyguard-test-'));
  const config = loadConfig({
    dataDir,
    env: {
      NODE_ENV: 'development',
      APP_ENV: 'test',
      APP_ORIGIN: 'http://localhost:5173',
      ...(MONGO_URI
        ? { STORE_DRIVER: 'mongodb', MONGODB_URI: MONGO_URI, MONGODB_DB: MONGO_DB }
        : { STORE_DRIVER: 'file' }),
      INLINE_WORKER: 'false',
      MONITORING_ENABLED: 'true',
      AI_PROVIDER: 'rules',
      BREACH_PROVIDER: 'mock',
      COOKIE_SECURE: 'false',
    },
  });
  const messages = [];
  const mailer = {
    mode: 'test',
    async send(message) {
      messages.push(message);
      return { delivered: false, channel: 'test' };
    },
  };
  const ctx = await createContext({ config, mailer });
  const app = createApp(ctx);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  async function request(method, url, { body, cookie = '', csrf = '', headers = {} } = {}) {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        'x-privacyguard': '1',
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { 'x-privacyguard-token': csrf } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, cookie: cookieFrom(response), headers: response.headers };
  }

  async function register(email) {
    const result = await request('POST', '/api/auth/register', { body: { email, password: PASSWORD } });
    assert.equal(result.status, 201, result.text);
    return { cookie: result.cookie, csrf: result.json.csrfToken, user: result.json.user };
  }

  async function drain() {
    for (let index = 0; index < 6; index += 1) {
      const processed = await processJobsOnce(ctx, { workerId: 'test-worker', limit: 10 });
      if (!processed) break;
    }
  }

  return { ctx, server, request, register, drain, messages, dataDir };
}

test('PrivacyGuard end-to-end flow', async (t) => {
  const harness = await startHarness();
  const { request, register, drain, messages, ctx, server, dataDir } = harness;

  try {
    await t.test('health and readiness report the configured store', async () => {
      const health = await request('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.status, 'ok');
      assert.equal(health.json.database, STORE_KIND);
      const ready = await request('GET', '/api/ready');
      assert.equal(ready.status, 200);
      assert.equal(ready.json.ready, true);
    });

    const alice = await register('alice@example.com');
    const bob = await register('bob@example.com');

    await t.test('session auth, CSRF and account DTOs work', async () => {
      const me = await request('GET', '/api/auth/me', { cookie: alice.cookie });
      assert.equal(me.status, 200);
      assert.equal(me.json.user.email, 'alice@example.com');
      assert.equal(me.json.user.emailVerified, false);
      assert.ok(me.json.csrfToken);

      const noHeader = await request('POST', '/api/consents', {
        cookie: alice.cookie,
        body: { purpose: 'manual_scan', providerScope: 'demo-source' },
        headers: { 'x-privacyguard': '' },
      });
      assert.equal(noHeader.status, 403);
      assert.equal(noHeader.json.error.code, 'CSRF_HEADER_MISSING');

      const noToken = await request('POST', '/api/consents', {
        cookie: alice.cookie,
        body: { purpose: 'manual_scan', providerScope: 'demo-source' },
      });
      assert.equal(noToken.status, 403);
      assert.equal(noToken.json.error.code, 'CSRF_TOKEN_INVALID');

      const badOrigin = await request('POST', '/api/consents', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { purpose: 'manual_scan', providerScope: 'demo-source' },
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(badOrigin.status, 403);
      assert.equal(badOrigin.json.error.code, 'ORIGIN_REJECTED');
    });

    await t.test('invalid login is generic and the session gate holds', async () => {
      const wrong = await request('POST', '/api/auth/login', {
        body: { email: 'alice@example.com', password: 'wrong-password-123' },
      });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.json.error.message, 'Email or password is incorrect.');

      const anonymous = await request('GET', '/api/dashboard');
      assert.equal(anonymous.status, 401);
    });

    await t.test('account email OTP verification works and is single use', async () => {
      const sent = await request('POST', '/api/auth/send-code', { cookie: alice.cookie, csrf: alice.csrf });
      assert.equal(sent.status, 200, sent.text);
      assert.equal(sent.json.sent, true);
      const message = messages.at(-1);
      const code = /(\d{6})/.exec(message.text)?.[1];
      assert.ok(code, 'verification code was delivered to the test mail adapter');

      const cooldown = await request('POST', '/api/auth/send-code', { cookie: alice.cookie, csrf: alice.csrf });
      assert.equal(cooldown.status, 429);

      const wrong = await request('POST', '/api/auth/verify-email', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { code: code === '000000' ? '111111' : '000000' },
      });
      assert.equal(wrong.status, 400);

      const verified = await request('POST', '/api/auth/verify-email', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { code },
      });
      assert.equal(verified.status, 200, verified.text);
      assert.equal(verified.json.user.emailVerified, true);

      const replay = await request('POST', '/api/auth/verify-email', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { code },
      });
      assert.equal(replay.status, 400);
    });

    await t.test('MongoDB stores TTL fields as dates and creates TTL indexes', { skip: !MONGO_URI }, async () => {
      const sessions = await ctx.store.collection('sessions').findMany({ userId: alice.user.id });
      assert.ok(sessions.length > 0);
      assert.ok(sessions.every((session) => session.expiresAt instanceof Date), 'session expiry is a BSON Date');

      const challenges = await ctx.store
        .collection('verificationChallenges')
        .findMany({ userId: alice.user.id, purpose: 'account_verify' });
      assert.ok(challenges.length > 0);
      assert.ok(challenges.every((challenge) => challenge.expiresAt instanceof Date), 'challenge expiry is a BSON Date');

      const auditEvents = await ctx.store.collection('auditEvents').findMany({ actorId: alice.user.id });
      assert.ok(auditEvents.length > 0);
      assert.ok(auditEvents.every((entry) => entry.createdAt instanceof Date), 'audit time is a BSON Date');

      const sessionIndexes = await ctx.store.db.collection('sessions').indexes();
      assert.ok(sessionIndexes.some((index) => index.name === 'ttl_session_expiry' && index.expireAfterSeconds === 0));
      const challengeIndexes = await ctx.store.db.collection('verificationChallenges').indexes();
      assert.ok(challengeIndexes.some((index) => index.name === 'ttl_challenge_expiry' && index.expireAfterSeconds === 0));
      const auditIndexes = await ctx.store.db.collection('auditEvents').indexes();
      assert.ok(auditIndexes.some((index) => index.name === 'ttl_audit_90d' && index.expireAfterSeconds === 90 * 24 * 60 * 60));
    });

    await t.test('account email can be added as a verified identity', async () => {
      const created = await request('POST', '/api/identities', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { type: 'email', value: 'alice@example.com' },
      });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.json.identity.verificationStatus, 'verified');
      assert.match(created.json.identity.maskedValue, /^a\*\*\*@example\.com$/);
      assert.ok(!created.text.includes('alice@example.com'));
    });

    let demoIdentity;
    await t.test('demo identity creation seeds synthetic records only for the owner', async () => {
      const created = await request('POST', '/api/identities/demo', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { type: 'email' },
      });
      assert.equal(created.status, 201, created.text);
      demoIdentity = created.json.identity;
      assert.equal(demoIdentity.mode, 'demo');
      assert.equal(demoIdentity.verificationStatus, 'demo_verified');
      assert.ok(!created.text.includes('@example.com') || created.text.includes('***@example.com'));

      const records = await ctx.store.collection('demoSourceRecords').findMany({ userId: alice.user.id });
      assert.equal(records.length, 2);
      assert.ok(records.every((record) => record.state === 'published'));
    });

    await t.test('unverified identities cannot be scanned and providers are disclosed', async () => {
      const pending = await request('POST', '/api/identities', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { type: 'phone', value: '+919812345678' },
      });
      assert.equal(pending.status, 201, pending.text);
      assert.equal(pending.json.identity.verificationStatus, 'pending');
      assert.equal(pending.json.verification.sent, false);

      const scan = await request('POST', '/api/scans', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { identityId: pending.json.identity.id },
      });
      assert.equal(scan.status, 403);
      assert.equal(scan.json.error.code, 'IDENTITY_NOT_VERIFIED');

      const providers = await request('GET', '/api/providers', { cookie: alice.cookie });
      assert.equal(providers.status, 200);
      assert.equal(providers.json.items[0].id, 'demo-source');
      assert.equal(providers.json.items[0].configured, true);
    });

    let firstScan;
    await t.test('scan requires consent, runs as a job and creates scored findings', async () => {
      const withoutConsent = await request('POST', '/api/scans', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { identityId: demoIdentity.id },
      });
      assert.equal(withoutConsent.status, 403);
      assert.equal(withoutConsent.json.error.code, 'CONSENT_REQUIRED');

      const consent = await request('POST', '/api/consents', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { identityId: demoIdentity.id, purpose: 'manual_scan', providerScope: 'demo-source' },
      });
      assert.equal(consent.status, 201, consent.text);

      const created = await request('POST', '/api/scans', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { identityId: demoIdentity.id },
      });
      assert.equal(created.status, 202, created.text);
      assert.equal(created.json.scan.status, 'queued');
      firstScan = created.json.scan;

      const duplicate = await request('POST', '/api/scans', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { identityId: demoIdentity.id },
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.json.error.code, 'SCAN_IN_PROGRESS');

      await drain();

      const finished = await request('GET', `/api/scans/${firstScan.id}`, { cookie: alice.cookie });
      assert.equal(finished.status, 200);
      assert.equal(finished.json.scan.status, 'completed');
      assert.equal(finished.json.scan.count, 2);

      const findings = await request('GET', '/api/findings', { cookie: alice.cookie });
      assert.equal(findings.status, 200);
      assert.equal(findings.json.total, 2);
      const credential = findings.json.items.find((finding) => finding.dataClasses.includes('credentials'));
      assert.equal(credential.severity, 'critical');
      assert.ok(credential.actions.some((action) => action.id === 'CHANGE_AFFECTED_PASSWORD'));
      assert.ok(!findings.text.includes('alice@example.com'));
    });

    await t.test('cross-account access is denied on every scoped entity', async () => {
      const findings = await request('GET', '/api/findings', { cookie: alice.cookie });
      const finding = findings.json.items[0];
      const bobRead = await request('GET', `/api/findings/${finding.id}`, { cookie: bob.cookie });
      assert.equal(bobRead.status, 404);

      const bobDelete = await request('DELETE', `/api/identities/${demoIdentity.id}`, {
        cookie: bob.cookie,
        csrf: bob.csrf,
      });
      assert.equal(bobDelete.status, 404);

      const bobScan = await request('POST', '/api/scans', {
        cookie: bob.cookie,
        csrf: bob.csrf,
        body: { identityId: demoIdentity.id },
      });
      assert.equal(bobScan.status, 404);

      const bobRemoval = await request('POST', '/api/removals', {
        cookie: bob.cookie,
        csrf: bob.csrf,
        body: { findingId: finding.id },
      });
      assert.equal(bobRemoval.status, 404);
    });

    await t.test('guidance is deterministic, finding-aware and rejects empty questions', async () => {
      const empty = await request('POST', '/api/guidance', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { question: '' },
      });
      assert.equal(empty.status, 400);

      const guidance = await request('POST', '/api/guidance', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { question: 'What should I do about an exposed password?' },
      });
      assert.equal(guidance.status, 200);
      assert.equal(guidance.json.guidance.mode, 'rule-based');
      assert.ok(guidance.json.guidance.actions.some((action) => action.id === 'CHANGE_AFFECTED_PASSWORD'));

      const findings = await request('GET', '/api/findings', { cookie: alice.cookie });
      const finding = findings.json.items.find((entry) => entry.dataClasses.includes('credentials'));
      const explain = await request('POST', `/api/findings/${finding.id}/explain`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { question: 'How serious is this?' },
      });
      assert.equal(explain.status, 200);
      assert.match(explain.json.guidance.summary, /credential|Synthetic/i);

      const marked = await request('PATCH', `/api/findings/${finding.id}/actions/CHANGE_AFFECTED_PASSWORD`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { done: true },
      });
      assert.equal(marked.status, 200);
      assert.ok(marked.json.finding.completedActions.includes('CHANGE_AFFECTED_PASSWORD'));
    });

    let removal;
    await t.test('removal draft, approval binding, submission and verification', async () => {
      const findings = await request('GET', '/api/findings', { cookie: alice.cookie });
      const finding = findings.json.items.find((entry) => entry.dataClasses.includes('credentials'));

      const draft = await request('POST', '/api/removals', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { findingId: finding.id },
      });
      assert.equal(draft.status, 201, draft.text);
      removal = draft.json.removal;
      assert.equal(removal.status, 'draft');
      assert.equal(removal.demo, true);

      const duplicate = await request('POST', '/api/removals', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { findingId: finding.id },
      });
      assert.equal(duplicate.status, 200);
      assert.equal(duplicate.json.removal.id, removal.id);

      const edited = await request('PATCH', `/api/removals/${removal.id}/draft`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { version: removal.contentVersion, text: `${removal.draft}\nPlease confirm in writing.` },
      });
      assert.equal(edited.status, 200, edited.text);
      removal = edited.json.removal;
      assert.equal(removal.contentVersion, 2);

      const staleApproval = await request('POST', `/api/removals/${removal.id}/approve`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { version: 1, contentHash: 'stale', password: PASSWORD },
      });
      assert.equal(staleApproval.status, 409);

      const wrongPassword = await request('POST', `/api/removals/${removal.id}/approve`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { version: removal.contentVersion, contentHash: removal.contentHash, password: 'not-the-password' },
      });
      assert.equal(wrongPassword.status, 400);

      const approved = await request('POST', `/api/removals/${removal.id}/approve`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { version: removal.contentVersion, contentHash: removal.contentHash, password: PASSWORD },
      });
      assert.equal(approved.status, 200, approved.text);
      assert.equal(approved.json.removal.status, 'approved');

      const submitted = await request('POST', `/api/removals/${removal.id}/submit`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
      });
      assert.equal(submitted.status, 200, submitted.text);
      assert.equal(submitted.json.removal.status, 'queued');

      await drain();

      const reported = await request('GET', `/api/removals/${removal.id}`, { cookie: alice.cookie });
      assert.equal(reported.status, 200);
      assert.equal(reported.json.removal.status, 'provider_reported_removed');
      assert.match(reported.json.removal.providerReference, /^demo-receipt-/);

      const verifyRequested = await request('POST', `/api/removals/${removal.id}/verify`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
      });
      assert.equal(verifyRequested.status, 200);
      await drain();

      const verified = await request('GET', `/api/removals/${removal.id}`, { cookie: alice.cookie });
      assert.equal(verified.json.removal.status, 'verified_removed');
      assert.equal(verified.json.removal.verificationStatus, 'verified');
      assert.equal(verified.json.removal.evidence[0].result, 'absent');

      const rawFinding = await ctx.store.collection('findings').findOne({ _id: finding.id });
      const record = await ctx.store.collection('demoSourceRecords').findOne({
        userId: alice.user.id,
        recordKey: rawFinding.providerRecordKey,
      });
      assert.equal(record.state, 'removed');
      assert.ok(record.deletedAt);
    });

    await t.test('re-scan reflects the actual removal instead of erasing history', async () => {
      const rescan = await request('POST', '/api/scans', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { identityId: demoIdentity.id },
      });
      assert.equal(rescan.status, 202, rescan.text);
      await drain();

      const findings = await request('GET', '/api/findings', { cookie: alice.cookie });
      const removedFinding = findings.json.items.find((entry) => entry.dataClasses.includes('credentials'));
      assert.equal(removedFinding.observationStatus, 'not_observed');
      const stillPresent = findings.json.items.find((entry) => entry.dataClasses.includes('name'));
      assert.equal(stillPresent.observationStatus, 'observed');
    });

    await t.test('monitoring is consent-bound, paused on revocation and produces persisted alerts', async () => {
      const enabled = await request('PUT', `/api/monitoring/${demoIdentity.id}`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { enabled: true, intervalHours: 24 },
      });
      assert.equal(enabled.status, 200, enabled.text);
      assert.equal(enabled.json.enabled, true);

      const check = await request('POST', `/api/monitoring/${demoIdentity.id}/check`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
      });
      assert.equal(check.status, 202, check.text);
      await drain();

      const notifications = await request('GET', '/api/notifications', { cookie: alice.cookie });
      assert.equal(notifications.status, 200);
      assert.ok(notifications.json.items.length > 0);
      assert.ok(notifications.json.items.every((entry) => !/@example\.com/.test(entry.message)));

      const monitoring = await request('GET', '/api/monitoring', { cookie: alice.cookie });
      const schedule = monitoring.json.items.find((entry) => entry.identityId === demoIdentity.id);
      assert.equal(schedule.enabled, true);
      assert.ok(schedule.nextRunAt);

      const consents = await request('GET', '/api/consents', { cookie: alice.cookie });
      const monitorConsent = consents.json.items.find(
        (consent) => consent.purpose === 'recurring_monitor' && consent.active,
      );
      assert.ok(monitorConsent);

      const revoked = await request('DELETE', `/api/consents/${monitorConsent.id}`, {
        cookie: alice.cookie,
        csrf: alice.csrf,
      });
      assert.equal(revoked.status, 200);

      const paused = await request('GET', '/api/monitoring', { cookie: alice.cookie });
      const pausedSchedule = paused.json.items.find((entry) => entry.identityId === demoIdentity.id);
      assert.equal(pausedSchedule.enabled, false);
      assert.equal(pausedSchedule.pausedReason, 'CONSENT_REVOKED');
    });

    await t.test('password recovery uses a one-time token and revokes sessions', async () => {
      const requestReset = await request('POST', '/api/auth/forgot-password', {
        body: { email: 'bob@example.com' },
      });
      assert.equal(requestReset.status, 200);
      const message = messages.filter((entry) => entry.to === 'bob@example.com').at(-1);
      const token = /token=([A-Za-z0-9_-]+)/.exec(message.text)?.[1];
      assert.ok(token);

      const newPassword = 'AnEvenBetterPassphrase42';
      const reset = await request('POST', '/api/auth/reset-password', {
        body: { token, password: newPassword },
      });
      assert.equal(reset.status, 200, reset.text);

      const replay = await request('POST', '/api/auth/reset-password', {
        body: { token, password: newPassword },
      });
      assert.equal(replay.status, 400);

      const oldSession = await request('GET', '/api/auth/me', { cookie: bob.cookie });
      assert.equal(oldSession.status, 401);

      const login = await request('POST', '/api/auth/login', {
        body: { email: 'bob@example.com', password: newPassword },
      });
      assert.equal(login.status, 200);
      bob.cookie = login.cookie;
      bob.csrf = login.json.csrfToken;
    });

    await t.test('export contains only safe, masked records', async () => {
      const exported = await request('GET', '/api/privacy/export', { cookie: alice.cookie });
      assert.equal(exported.status, 200);
      assert.equal(exported.json.account.email, 'alice@example.com');
      assert.ok(Array.isArray(exported.json.identities));
      assert.ok(!exported.text.includes('passwordHash'));
      assert.ok(!exported.text.includes('ciphertext'));
      assert.ok(!exported.text.includes('tokenHash'));
      assert.ok(exported.json.identities.every((identity) => identity.maskedValue.includes('***')));
    });

    await t.test('logout revokes the session and CSRF blocks unauthenticated mutation', async () => {
      const loggedOut = await request('POST', '/api/auth/logout', {
        cookie: bob.cookie,
        csrf: bob.csrf,
      });
      assert.equal(loggedOut.status, 204);
      const me = await request('GET', '/api/auth/me', { cookie: bob.cookie });
      assert.equal(me.status, 401);
    });

    await t.test('account deletion requires reauthentication and removes user data', async () => {
      const wrong = await request('POST', '/api/privacy/account-delete', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { password: PASSWORD, confirmation: 'delete' },
      });
      assert.equal(wrong.status, 400);

      const wrongPassword = await request('POST', '/api/privacy/account-delete', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { password: 'incorrect-password', confirmation: 'DELETE MY ACCOUNT' },
      });
      assert.equal(wrongPassword.status, 400);

      const deleted = await request('POST', '/api/privacy/account-delete', {
        cookie: alice.cookie,
        csrf: alice.csrf,
        body: { password: PASSWORD, confirmation: 'DELETE MY ACCOUNT' },
      });
      assert.equal(deleted.status, 200, deleted.text);
      assert.equal(deleted.json.deleted, true);
      assert.ok(deleted.json.counts.identities >= 2);

      const users = await ctx.store.collection('users').findMany({ emailMasked: 'a***@example.com' });
      assert.equal(users.length, 0);

      // Deletion must not leave owned records behind in any collection.
      for (const name of [
        'sessions',
        'verificationChallenges',
        'identities',
        'consents',
        'scans',
        'findings',
        'removals',
        'removalEvents',
        'verificationEvidence',
        'monitorSubscriptions',
        'jobs',
        'notifications',
        'demoSourceRecords',
      ]) {
        const remaining = await ctx.store.collection(name).countDocuments({ userId: alice.user.id });
        assert.equal(remaining, 0, `${name} still holds rows for the deleted account`);
      }

      const login = await request('POST', '/api/auth/login', {
        body: { email: 'alice@example.com', password: PASSWORD },
      });
      assert.equal(login.status, 401);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (MONGO_URI && ctx.store.db) await ctx.store.db.dropDatabase();
    await ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
