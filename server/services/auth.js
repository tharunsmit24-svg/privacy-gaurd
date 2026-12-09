import crypto from 'node:crypto';
import { AppError, badRequest, conflict, notFound, unauthorized } from '../errors.js';
import {
  csrfTokenFor,
  hashPassword,
  normalizeEmail,
  otpDigest,
  recoveryDigest,
  safeEqual,
  sha256Base64,
  validatePassword,
  verifyPassword,
  generateOtp,
  randomToken,
  maskEmail,
} from '../security.js';
import { audit } from './audit.js';

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const RECOVERY_TTL_MS = 30 * 60 * 1000;

const cookieOptions = (config) => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: config.cookieSecure,
  path: '/api',
  maxAge: config.sessionTtlHours * 60 * 60 * 1000,
});

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

export function accountEmail(ctx, user) {
  return ctx.vault.decrypt(
    {
      ciphertext: user.emailCipher,
      iv: user.emailIv,
      tag: user.emailTag,
      keyVersion: user.emailKeyVersion,
    },
    { userId: user._id, identityId: 'account', type: 'email' },
  );
}

export function accountDto(ctx, user) {
  return {
    id: user._id,
    email: accountEmail(ctx, user),
    emailMasked: user.emailMasked,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt,
    settings: {
      timezone: user.settings?.timezone || 'Asia/Kolkata',
      emailNotifications: Boolean(user.settings?.emailNotifications),
      monitorDefault: Boolean(user.settings?.monitorDefault),
    },
    security: {
      passwordHashVersion: user.passwordHashVersion || 1,
      lastLoginAt: user.lastLoginAt || null,
      failedLoginCount: user.failedLogins || 0,
    },
    ai: {
      provider: ctx.config.ai.provider,
      configured: ctx.config.ai.configured,
      dailyLimit: ctx.config.ai.dailyLimit,
      usedToday: user.usage?.aiDate === ctx.clock().toISOString().slice(0, 10) ? user.usage?.aiCount || 0 : 0,
    },
    delivery: {
      smtpConfigured: ctx.config.smtp.configured,
      mailMode: ctx.mailer.mode,
      smsConfigured: ctx.config.phone.configured,
    },
    policyVersion: ctx.config.policyVersion,
    releaseVersion: ctx.config.releaseVersion,
  };
}

function sealAccountEmail(ctx, userId, email) {
  return ctx.vault.encrypt(email, { userId, identityId: 'account', type: 'email' });
}

export async function createSession(ctx, userId, { ip = '', userAgent = '' } = {}) {
  const token = randomToken(32);
  const tokenHash = sha256Base64(token);
  const now = ctx.clock();
  const expiresAt = new Date(now.getTime() + ctx.config.sessionTtlHours * 3600 * 1000);
  await ctx.store.collection('sessions').insertOne({
    _id: crypto.randomUUID(),
    tokenHash,
    userId,
    createdAt: now.toISOString(),
    issuedAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt,
    revokedAt: null,
    ip: String(ip).slice(0, 80),
    userAgent: String(userAgent).slice(0, 200),
  });
  return {
    token,
    csrfToken: csrfTokenFor(ctx.config.keys.csrfSecret, tokenHash),
    expiresAt: expiresAt.toISOString(),
  };
}

export function setSessionCookie(res, config, token) {
  res.cookie(config.cookieName, token, cookieOptions(config));
}

export function clearSessionCookie(res, config) {
  res.clearCookie(config.cookieName, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    path: '/api',
  });
}

export async function findSession(ctx, token) {
  if (!token) return null;
  const tokenHash = sha256Base64(token);
  const session = await ctx.store.collection('sessions').findOne({ tokenHash });
  if (!session) return null;
  if (session.revokedAt) return null;
  const now = ctx.clock();
  if (new Date(session.expiresAt).getTime() <= now.getTime()) return null;
  const issuedAt = new Date(session.issuedAt || session.createdAt).getTime();
  if (now.getTime() - issuedAt > ctx.config.sessionTtlHours * 3600 * 1000) return null;
  const lastSeen = new Date(session.lastSeenAt || session.createdAt).getTime();
  if (now.getTime() - lastSeen > ctx.config.sessionIdleMinutes * 60 * 1000) return null;
  return { session, tokenHash, csrfToken: csrfTokenFor(ctx.config.keys.csrfSecret, tokenHash) };
}

export async function register(ctx, { email, password, ip, userAgent }) {
  const normalized = normalizeEmail(email);
  if (!normalized.ok) throw badRequest('INVALID_EMAIL', normalized.reason);
  const policy = validatePassword(password);
  if (!policy.ok) throw badRequest('WEAK_PASSWORD', policy.reason);

  const lookup = ctx.vault.lookup(normalized.value, { purpose: 'login', userId: 'global' });
  const existing = await ctx.store.collection('users').findOne({ emailLookupHmac: lookup });
  if (existing) throw conflict('EMAIL_IN_USE', 'An account with this email already exists. Try signing in instead.');

  const userId = crypto.randomUUID();
  const sealed = sealAccountEmail(ctx, userId, normalized.value);
  const now = ctx.clock().toISOString();
  const user = {
    _id: userId,
    emailCipher: sealed.ciphertext,
    emailIv: sealed.iv,
    emailTag: sealed.tag,
    emailKeyVersion: sealed.keyVersion,
    emailLookupHmac: lookup,
    emailMasked: maskEmail(normalized.value),
    emailVerified: false,
    passwordHash: await hashPassword(password),
    passwordHashVersion: 1,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    lastLoginAt: null,
    failedLogins: 0,
    lockedUntil: null,
    settings: { timezone: 'Asia/Kolkata', emailNotifications: false, monitorDefault: false },
    usage: { aiDate: '', aiCount: 0 },
    schemaVersion: 1,
  };
  await ctx.store.collection('users').insertOne(user);
  const session = await createSession(ctx, userId, { ip, userAgent });
  await audit(ctx, { actorId: userId, eventType: 'auth.registered', targetKind: 'user', targetId: userId });
  return { user, session };
}

export async function login(ctx, { email, password, ip, userAgent }) {
  const normalized = normalizeEmail(email);
  const generic = () => new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  if (!normalized.ok) {
    await verifyPassword(password || '', ctx.dummyHash);
    throw generic();
  }
  const lookup = ctx.vault.lookup(normalized.value, { purpose: 'login', userId: 'global' });
  const user = await ctx.store.collection('users').findOne({ emailLookupHmac: lookup });
  if (!user) {
    await verifyPassword(typeof password === 'string' ? password : '', ctx.dummyHash);
    throw generic();
  }
  if (user.status !== 'active') throw generic();

  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > ctx.clock().getTime()) {
    throw new AppError(429, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again in a few minutes.');
  }

  const valid = await verifyPassword(typeof password === 'string' ? password : '', user.passwordHash);
  if (!valid) {
    const failed = Number(user.failedLogins || 0) + 1;
    const lockedUntil = failed >= 8 ? new Date(ctx.clock().getTime() + 15 * 60 * 1000).toISOString() : null;
    await ctx.store.collection('users').updateOne(
      { _id: user._id },
      { $set: { failedLogins: failed, lockedUntil } },
    );
    await audit(ctx, {
      actorId: user._id,
      eventType: 'auth.login_failed',
      targetKind: 'user',
      targetId: user._id,
      outcome: 'failure',
    });
    throw generic();
  }

  await ctx.store.collection('users').updateOne(
    { _id: user._id },
    { $set: { failedLogins: 0, lockedUntil: null, lastLoginAt: ctx.clock().toISOString() } },
  );
  const session = await createSession(ctx, user._id, { ip, userAgent });
  await audit(ctx, { actorId: user._id, eventType: 'auth.login', targetKind: 'user', targetId: user._id });
  return { user, session };
}

export async function logout(ctx, session) {
  if (!session) return;
  await ctx.store.collection('sessions').updateOne(
    { _id: session._id, revokedAt: null },
    { $set: { revokedAt: ctx.clock().toISOString() } },
  );
  await audit(ctx, {
    actorId: session.userId,
    eventType: 'auth.logout',
    targetKind: 'session',
    targetId: session._id,
  });
}

export async function revokeAllSessions(ctx, userId, exceptSessionId = null) {
  const sessions = await ctx.store.collection('sessions').findMany({ userId, revokedAt: null });
  let count = 0;
  for (const session of sessions) {
    if (exceptSessionId && session._id === exceptSessionId) continue;
    await ctx.store.collection('sessions').updateOne(
      { _id: session._id },
      { $set: { revokedAt: ctx.clock().toISOString() } },
    );
    count += 1;
  }
  await audit(ctx, {
    actorId: userId,
    eventType: 'auth.sessions_revoked',
    targetKind: 'user',
    targetId: userId,
  });
  return count;
}

async function latestChallenge(ctx, filter) {
  return ctx.store.collection('verificationChallenges').findOne(
    { ...filter, consumedAt: null },
    { sort: { sentAt: -1 } },
  );
}

export async function sendAccountCode(ctx, user) {
  if (user.emailVerified) throw conflict('ALREADY_VERIFIED', 'This email is already verified.');
  const now = ctx.clock();
  const previous = await latestChallenge(ctx, { userId: user._id, purpose: 'account_verify' });
  if (previous && now.getTime() - new Date(previous.sentAt).getTime() < OTP_COOLDOWN_MS) {
    throw new AppError(429, 'OTP_COOLDOWN', 'A code was just sent. Wait 60 seconds before requesting another.');
  }
  const code = generateOtp();
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
  const digest = otpDigest(ctx.config.keys.otpSecret, {
    code,
    purpose: 'account_verify',
    userId: user._id,
    expiresAt: expiresAt.toISOString(),
  });
  await ctx.store.collection('verificationChallenges').deleteMany({
    userId: user._id,
    purpose: 'account_verify',
    consumedAt: null,
  });
  await ctx.store.collection('verificationChallenges').insertOne({
    _id: crypto.randomUUID(),
    userId: user._id,
    identityId: null,
    purpose: 'account_verify',
    digest,
    attempts: 0,
    sentAt: now.toISOString(),
    // A Date (not an ISO string) so the Mongo TTL index actually expires it.
    expiresAt,
    consumedAt: null,
  });
  const email = accountEmail(ctx, user);
  const delivery = await ctx.mailer.send({
    to: email,
    subject: 'PrivacyGuard: verify your email address',
    text: `Your PrivacyGuard verification code is ${code}. It expires in 10 minutes. If you did not request it, ignore this message.`,
  });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'auth.verification_sent',
    targetKind: 'user',
    targetId: user._id,
  });
  return { sent: true, delivery: delivery.channel, expiresInSeconds: OTP_TTL_MS / 1000 };
}

export async function verifyAccountCode(ctx, user, code) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw badRequest('INVALID_CODE', 'Enter the six-digit code.');
  }
  const challenge = await latestChallenge(ctx, { userId: user._id, purpose: 'account_verify' });
  if (!challenge) throw badRequest('CODE_NOT_REQUESTED', 'Request a new verification code first.');
  if (new Date(challenge.expiresAt).getTime() <= ctx.clock().getTime()) {
    throw badRequest('CODE_EXPIRED', 'That code has expired. Request a new one.');
  }
  if (Number(challenge.attempts) >= OTP_MAX_ATTEMPTS) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Request a new code.');
  }
  const digest = otpDigest(ctx.config.keys.otpSecret, {
    code,
    purpose: 'account_verify',
    userId: user._id,
    expiresAt: new Date(challenge.expiresAt).toISOString(),
  });
  await ctx.store.collection('verificationChallenges').updateOne(
    { _id: challenge._id },
    { $inc: { attempts: 1 } },
  );
  if (!safeEqual(digest, challenge.digest)) {
    throw badRequest('INVALID_CODE', 'That code is not correct.');
  }
  await ctx.store.collection('verificationChallenges').updateOne(
    { _id: challenge._id, consumedAt: null },
    { $set: { consumedAt: ctx.clock().toISOString() } },
  );
  await ctx.store.collection('users').updateOne(
    { _id: user._id },
    { $set: { emailVerified: true, updatedAt: ctx.clock().toISOString() } },
  );
  await audit(ctx, {
    actorId: user._id,
    eventType: 'auth.email_verified',
    targetKind: 'user',
    targetId: user._id,
  });
  return { verified: true };
}

export async function requestRecovery(ctx, email) {
  const normalized = normalizeEmail(email);
  const generic = { ok: true, message: 'If an account exists for that address, a reset link has been sent.' };
  if (!normalized.ok) return generic;
  const lookup = ctx.vault.lookup(normalized.value, { purpose: 'login', userId: 'global' });
  const user = await ctx.store.collection('users').findOne({ emailLookupHmac: lookup, status: 'active' });
  if (!user) return generic;

  const now = ctx.clock();
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + RECOVERY_TTL_MS).toISOString();
  const digest = recoveryDigest(ctx.config.keys.otpSecret, { token, userId: user._id, expiresAt });
  await ctx.store.collection('verificationChallenges').deleteMany({
    userId: user._id,
    purpose: 'password_reset',
    consumedAt: null,
  });
  await ctx.store.collection('verificationChallenges').insertOne({
    _id: crypto.randomUUID(),
    userId: user._id,
    identityId: null,
    purpose: 'password_reset',
    tokenLookup: sha256Base64(token),
    digest,
    attempts: 0,
    sentAt: now.toISOString(),
    expiresAt: new Date(expiresAt),
    consumedAt: null,
  });
  await ctx.mailer.send({
    to: normalized.value,
    subject: 'PrivacyGuard: password reset',
    text: `Use this link within 30 minutes to reset your PrivacyGuard password: ${ctx.config.origin}/#/reset?token=${encodeURIComponent(token)}\n\nIf you did not request this, ignore the message. Your password has not changed.`,
  });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'auth.recovery_requested',
    targetKind: 'user',
    targetId: user._id,
  });
  return generic;
}

export async function resetPassword(ctx, { token, password }) {
  if (typeof token !== 'string' || token.length < 20) throw badRequest('INVALID_TOKEN', 'That reset link is not valid.');
  const policy = validatePassword(password);
  if (!policy.ok) throw badRequest('WEAK_PASSWORD', policy.reason);
  const challenge = await ctx.store.collection('verificationChallenges').findOne({
    purpose: 'password_reset',
    tokenLookup: sha256Base64(token),
    consumedAt: null,
  });
  if (!challenge) throw badRequest('INVALID_TOKEN', 'That reset link is not valid or has already been used.');
  if (new Date(challenge.expiresAt).getTime() <= ctx.clock().getTime()) {
    throw badRequest('TOKEN_EXPIRED', 'That reset link has expired. Request a new one.');
  }
  const digest = recoveryDigest(ctx.config.keys.otpSecret, {
    token,
    userId: challenge.userId,
    expiresAt: new Date(challenge.expiresAt).toISOString(),
  });
  if (!safeEqual(digest, challenge.digest)) throw badRequest('INVALID_TOKEN', 'That reset link is not valid.');

  await ctx.store.collection('verificationChallenges').updateOne(
    { _id: challenge._id, consumedAt: null },
    { $set: { consumedAt: ctx.clock().toISOString() } },
  );
  await ctx.store.collection('users').updateOne(
    { _id: challenge.userId },
    {
      $set: {
        passwordHash: await hashPassword(password),
        passwordHashVersion: 1,
        failedLogins: 0,
        lockedUntil: null,
        updatedAt: ctx.clock().toISOString(),
      },
    },
  );
  await revokeAllSessions(ctx, challenge.userId);
  await audit(ctx, {
    actorId: challenge.userId,
    eventType: 'auth.password_reset',
    targetKind: 'user',
    targetId: challenge.userId,
  });
  return { reset: true };
}

export async function changePassword(ctx, user, { currentPassword, newPassword, exceptSessionId = null }) {
  const valid = await verifyPassword(currentPassword || '', user.passwordHash);
  if (!valid) throw badRequest('INVALID_CREDENTIALS', 'Your current password is not correct.');
  const policy = validatePassword(newPassword);
  if (!policy.ok) throw badRequest('WEAK_PASSWORD', policy.reason);
  await ctx.store.collection('users').updateOne(
    { _id: user._id },
    {
      $set: {
        passwordHash: await hashPassword(newPassword),
        passwordHashVersion: 1,
        updatedAt: ctx.clock().toISOString(),
      },
    },
  );
  const revoked = await revokeAllSessions(ctx, user._id, exceptSessionId);
  return { changed: true, revokedSessions: revoked };
}

export async function requireUser(ctx, userId) {
  const user = await ctx.store.collection('users').findOne({ _id: userId });
  if (!user || user.status !== 'active') throw unauthorized();
  return user;
}
