import crypto from 'node:crypto';
import { AppError, badRequest, conflict, notFound } from '../errors.js';
import {
  generateOtp,
  maskIdentity,
  normalizeIdentity,
  otpDigest,
  safeEqual,
  sha256Base64,
} from '../security.js';
import { audit } from './audit.js';

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

export function identityDto(identity) {
  const isDemo = identity.mode === 'demo';
  return {
    id: identity._id,
    type: identity.type,
    maskedValue: identity.maskedValue,
    mode: identity.mode,
    verificationStatus: identity.verificationStatus,
    verifiedAt: identity.verifiedAt || null,
    createdAt: identity.createdAt,
    origin: identity.origin || 'manual',
    demo: isDemo,
    supportedProviders: identity.type === 'email' ? ['demo-source', 'hibp'] : ['demo-source'],
    verificationNote:
      identity.verificationStatus === 'demo_verified'
        ? 'Synthetic demo identity. It exists only inside this account.'
        : identity.verificationStatus === 'verified'
          ? 'Ownership verified. You can consent to a scan.'
          : identity.type === 'phone'
            ? 'SMS verification is not configured, so this number stays pending and cannot be scanned live.'
            : 'Verify ownership before scanning.',
  };
}

export async function listIdentities(ctx, userId) {
  const identities = await ctx.store
    .collection('identities')
    .findMany({ userId, deletedAt: null }, { sort: { createdAt: -1 }, limit: 50 });
  return identities.map(identityDto);
}

export async function getOwnedIdentity(ctx, userId, identityId) {
  const identity = await ctx.store.collection('identities').findOne({
    _id: identityId,
    userId,
    deletedAt: null,
  });
  if (!identity) throw notFound('Identity not found.');
  return identity;
}

export async function decryptIdentity(ctx, identity) {
  return ctx.vault.decrypt(
    {
      ciphertext: identity.ciphertext,
      iv: identity.iv,
      tag: identity.tag,
      keyVersion: identity.keyVersion,
    },
    { userId: identity.userId, identityId: identity._id, type: identity.type },
  );
}

async function findDuplicate(ctx, userId, type, lookupHmac) {
  return ctx.store.collection('identities').findOne({
    userId,
    type,
    lookupHmac,
    mode: 'live',
    deletedAt: null,
  });
}

export async function createIdentity(ctx, user, { type, value }) {
  const normalized = normalizeIdentity(type, value);
  if (!normalized.ok) throw badRequest('INVALID_IDENTITY', normalized.reason);

  const lookupHmac = ctx.vault.lookup(normalized.value, { purpose: 'identity', userId: user._id });
  const duplicate = await findDuplicate(ctx, user._id, normalized.type, lookupHmac);
  if (duplicate) throw conflict('IDENTITY_EXISTS', 'That identity is already in your account.');

  const id = crypto.randomUUID();
  const sealed = ctx.vault.encrypt(normalized.value, { userId: user._id, identityId: id, type: normalized.type });
  const accountEmail = await import('./auth.js').then((module) => module.accountEmail(ctx, user));
  const matchesAccountEmail =
    normalized.type === 'email' && accountEmail.toLowerCase() === normalized.value.toLowerCase();
  const verified = matchesAccountEmail && user.emailVerified;
  const now = ctx.clock().toISOString();

  const identity = {
    _id: id,
    userId: user._id,
    type: normalized.type,
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    tag: sealed.tag,
    keyVersion: sealed.keyVersion,
    lookupHmac,
    maskedValue: maskIdentity(normalized.type, normalized.value),
    mode: 'live',
    verificationStatus: verified ? 'verified' : 'pending',
    verifiedAt: verified ? now : null,
    origin: 'manual',
    createdAt: now,
    deletedAt: null,
  };
  await ctx.store.collection('identities').insertOne(identity);
  await audit(ctx, {
    actorId: user._id,
    eventType: 'identity.created',
    targetKind: 'identity',
    targetId: id,
  });

  let verification = null;
  if (!verified && normalized.type === 'email') {
    verification = await sendIdentityCode(ctx, user, id, { quiet: true }).catch((error) => ({
      sent: false,
      reason: error.code || 'SEND_FAILED',
    }));
  }
  if (!verified && normalized.type === 'phone') {
    verification = {
      sent: false,
      reason: 'PHONE_VERIFICATION_UNAVAILABLE',
      message:
        'No SMS verification provider is configured. This number stays pending and cannot be scanned. Use a demo identity to explore the workflow.',
    };
  }
  return { identity: identityDto(identity), verification };
}

const DEMO_SOURCES = {
  email: [
    {
      recordKey: 'synth-a',
      sourceLabel: 'Synthetic breach A',
      breachDate: '2024-03-12T00:00:00.000Z',
      dataClasses: ['email', 'name'],
    },
    {
      recordKey: 'synth-c',
      sourceLabel: 'Synthetic credential dump C',
      breachDate: '2025-01-08T00:00:00.000Z',
      dataClasses: ['email', 'credentials'],
    },
  ],
  phone: [
    {
      recordKey: 'synth-b',
      sourceLabel: 'Synthetic breach B',
      breachDate: '2024-09-21T00:00:00.000Z',
      dataClasses: ['phone', 'address'],
    },
  ],
};

export async function seedDemoRecords(ctx, userId, identity) {
  const fixtures = DEMO_SOURCES[identity.type] || DEMO_SOURCES.email;
  for (const fixture of fixtures) {
    const recordKey = `${fixture.recordKey}-${identity._id.slice(0, 8)}`;
    try {
      await ctx.store.collection('demoSourceRecords').insertOne({
        _id: crypto.randomUUID(),
        userId,
        demoIdentityId: identity._id,
        recordKey,
        sourceLabel: fixture.sourceLabel,
        breachDate: fixture.breachDate,
        dataClasses: fixture.dataClasses,
        state: 'published',
        fixture: true,
        createdAt: ctx.clock().toISOString(),
        deletedAt: null,
      });
    } catch (error) {
      if (!(error.code === 11000)) throw error;
    }
  }
}

export async function createDemoIdentity(ctx, user, { type = 'email' } = {}) {
  if (!['email', 'phone'].includes(type)) throw badRequest('INVALID_INPUT', 'Demo identity type must be email or phone.');
  const suffix = crypto.randomBytes(5).toString('hex');
  const value = type === 'email' ? `demo.${suffix}@example.com` : `+9190000${String(crypto.randomInt(0, 100000)).padStart(5, '0')}`;
  const id = crypto.randomUUID();
  const sealed = ctx.vault.encrypt(value, { userId: user._id, identityId: id, type });
  const lookupHmac = ctx.vault.lookup(value, { purpose: 'identity', userId: user._id });
  const now = ctx.clock().toISOString();
  const identity = {
    _id: id,
    userId: user._id,
    type,
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    tag: sealed.tag,
    keyVersion: sealed.keyVersion,
    lookupHmac,
    maskedValue: maskIdentity(type, value),
    mode: 'demo',
    verificationStatus: 'demo_verified',
    verifiedAt: now,
    origin: 'demo',
    createdAt: now,
    deletedAt: null,
  };
  await ctx.store.collection('identities').insertOne(identity);
  await seedDemoRecords(ctx, user._id, identity);
  await audit(ctx, {
    actorId: user._id,
    eventType: 'identity.demo_created',
    targetKind: 'identity',
    targetId: id,
  });
  return identityDto(identity);
}

export async function sendIdentityCode(ctx, user, identityId, { quiet = false } = {}) {
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  if (identity.mode === 'demo') throw conflict('DEMO_IDENTITY', 'Demo identities do not need a code.');
  if (identity.verificationStatus === 'verified') throw conflict('ALREADY_VERIFIED', 'This identity is already verified.');
  if (identity.type !== 'email') {
    throw new AppError(
      503,
      'PHONE_VERIFICATION_UNAVAILABLE',
      'No SMS verification provider is configured. This number cannot be verified or scanned.',
    );
  }
  const now = ctx.clock();
  const previous = await ctx.store.collection('verificationChallenges').findOne(
    { userId: user._id, identityId, purpose: 'identity_verify', consumedAt: null },
    { sort: { sentAt: -1 } },
  );
  if (previous && now.getTime() - new Date(previous.sentAt).getTime() < OTP_COOLDOWN_MS) {
    throw new AppError(429, 'OTP_COOLDOWN', 'A code was just sent. Wait 60 seconds before requesting another.');
  }
  const code = generateOtp();
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
  const digest = otpDigest(ctx.config.keys.otpSecret, {
    code,
    purpose: 'identity_verify',
    userId: user._id,
    identityId,
    expiresAt: expiresAt.toISOString(),
  });
  await ctx.store.collection('verificationChallenges').deleteMany({
    userId: user._id,
    identityId,
    purpose: 'identity_verify',
    consumedAt: null,
  });
  await ctx.store.collection('verificationChallenges').insertOne({
    _id: crypto.randomUUID(),
    userId: user._id,
    identityId,
    purpose: 'identity_verify',
    digest,
    attempts: 0,
    sentAt: now.toISOString(),
    expiresAt,
    consumedAt: null,
  });
  const value = await decryptIdentity(ctx, identity);
  const delivery = await ctx.mailer.send({
    to: value,
    subject: 'PrivacyGuard: confirm this email address',
    text: `Your PrivacyGuard confirmation code is ${code}. It expires in 10 minutes. If you did not add this address, ignore the message.`,
  });
  if (!quiet) {
    await audit(ctx, {
      actorId: user._id,
      eventType: 'identity.verification_sent',
      targetKind: 'identity',
      targetId: identityId,
    });
  }
  return { sent: true, delivery: delivery.channel, expiresInSeconds: OTP_TTL_MS / 1000 };
}

export async function verifyIdentityCode(ctx, user, identityId, code) {
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw badRequest('INVALID_CODE', 'Enter the six-digit code.');
  const challenge = await ctx.store.collection('verificationChallenges').findOne(
    { userId: user._id, identityId, purpose: 'identity_verify', consumedAt: null },
    { sort: { sentAt: -1 } },
  );
  if (!challenge) throw badRequest('CODE_NOT_REQUESTED', 'Request a new confirmation code first.');
  if (new Date(challenge.expiresAt).getTime() <= ctx.clock().getTime()) {
    throw badRequest('CODE_EXPIRED', 'That code has expired. Request a new one.');
  }
  if (Number(challenge.attempts) >= OTP_MAX_ATTEMPTS) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Request a new code.');
  }
  const digest = otpDigest(ctx.config.keys.otpSecret, {
    code,
    purpose: 'identity_verify',
    userId: user._id,
    identityId,
    expiresAt: new Date(challenge.expiresAt).toISOString(),
  });
  await ctx.store.collection('verificationChallenges').updateOne(
    { _id: challenge._id },
    { $inc: { attempts: 1 } },
  );
  if (!safeEqual(digest, challenge.digest)) throw badRequest('INVALID_CODE', 'That code is not correct.');
  await ctx.store.collection('verificationChallenges').updateOne(
    { _id: challenge._id, consumedAt: null },
    { $set: { consumedAt: ctx.clock().toISOString() } },
  );
  const now = ctx.clock().toISOString();
  await ctx.store.collection('identities').updateOne(
    { _id: identityId, userId: user._id },
    { $set: { verificationStatus: 'verified', verifiedAt: now } },
  );
  await audit(ctx, {
    actorId: user._id,
    eventType: 'identity.verified',
    targetKind: 'identity',
    targetId: identityId,
  });
  const updated = await getOwnedIdentity(ctx, user._id, identityId);
  return identityDto(updated);
}

export async function deleteIdentity(ctx, user, identityId) {
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  const now = ctx.clock().toISOString();
  await ctx.store.collection('identities').updateOne(
    { _id: identity._id, userId: user._id },
    { $set: { deletedAt: now, verificationStatus: 'revoked' } },
  );
  await ctx.store.collection('consents').updateOne(
    { userId: user._id, identityId: identity._id, revokedAt: null },
    { $set: { revokedAt: now } },
  );
  await ctx.store.collection('monitorSubscriptions').deleteMany({ userId: user._id, identityId: identity._id });
  const jobs = await ctx.store.collection('jobs').findMany({
    userId: user._id,
    identityId: identity._id,
    status: { $in: ['queued', 'running'] },
  });
  for (const job of jobs) {
    await ctx.store.collection('jobs').updateOne(
      { _id: job._id },
      { $set: { status: 'cancelled', safeError: 'IDENTITY_REMOVED', completedAt: now } },
    );
  }
  await ctx.store.collection('demoSourceRecords').deleteMany({ userId: user._id, demoIdentityId: identity._id });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'identity.deleted',
    targetKind: 'identity',
    targetId: identity._id,
  });
  return { deleted: true };
}

export async function simulateExposure(ctx, user, { identityId }) {
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  if (identity.mode !== 'demo') throw conflict('DEMO_ONLY', 'New synthetic records can only be added to demo identities.');
  const record = {
    _id: crypto.randomUUID(),
    userId: user._id,
    demoIdentityId: identity._id,
    recordKey: `synth-live-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    sourceLabel: 'Synthetic breach D',
    breachDate: new Date().toISOString(),
    dataClasses: identity.type === 'phone' ? ['phone', 'financial'] : ['email', 'address'],
    state: 'published',
    fixture: true,
    createdAt: ctx.clock().toISOString(),
    deletedAt: null,
  };
  await ctx.store.collection('demoSourceRecords').insertOne(record);
  await audit(ctx, {
    actorId: user._id,
    eventType: 'demo.exposure_simulated',
    targetKind: 'demoSourceRecord',
    targetId: record._id,
  });
  return { created: true, recordKey: record.recordKey, sourceLabel: record.sourceLabel };
}

export async function resetDemoSource(ctx, user) {
  const identities = await ctx.store.collection('identities').findMany({
    userId: user._id,
    mode: 'demo',
    deletedAt: null,
  });
  await ctx.store.collection('demoSourceRecords').deleteMany({ userId: user._id });
  for (const identity of identities) {
    await seedDemoRecords(ctx, user._id, identity);
  }
  const demoFindings = await ctx.store.collection('findings').findMany({ userId: user._id, mode: 'demo' });
  const findings = await ctx.store.collection('findings').deleteMany({ userId: user._id, mode: 'demo' });
  await ctx.store.collection('removals').deleteMany({ userId: user._id, mode: 'demo' });
  await ctx.store.collection('scans').deleteMany({ userId: user._id, mode: 'demo' });
  await ctx.store.collection('notifications').deleteMany({
    userId: user._id,
    eventKey: { $regex: '^finding:' },
  });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'demo.reset',
    targetKind: 'workspace',
    targetId: user._id,
  });
  return {
    reset: true,
    identities: identities.length,
    seededRecords: identities.length * 2,
    clearedFindings: findings.deletedCount,
    note: 'Synthetic records were recreated. This never touches a real third-party system.',
  };
}

export function tokenFingerprint(token) {
  return sha256Base64(token).slice(0, 8);
}
