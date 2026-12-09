import crypto from 'node:crypto';
import { badRequest, conflict, forbidden, notFound, requireEnum } from '../errors.js';
import { audit } from './audit.js';

export const CONSENT_PURPOSES = [
  'manual_scan',
  'recurring_monitor',
  'external_ai',
  'removal_submission',
  'email_notifications',
];

export const PURPOSE_LABELS = {
  manual_scan: 'One-time exposure check',
  recurring_monitor: 'Recurring monitoring',
  external_ai: 'External AI guidance',
  removal_submission: 'Removal request submission',
  email_notifications: 'Email notifications',
};

function dto(ctx, consent, identities = new Map()) {
  return {
    id: consent._id,
    identityId: consent.identityId,
    identityMasked: consent.identityId ? identities.get(consent.identityId)?.maskedValue || 'Removed identity' : 'Account-wide',
    purpose: consent.purpose,
    purposeLabel: PURPOSE_LABELS[consent.purpose] || consent.purpose,
    providerScope: consent.providerScope,
    policyVersion: consent.policyVersion,
    disclosureVersion: consent.disclosureVersion,
    grantedAt: consent.grantedAt,
    revokedAt: consent.revokedAt || null,
    active: !consent.revokedAt,
  };
}

export async function listConsents(ctx, userId) {
  const [consents, identities] = await Promise.all([
    ctx.store.collection('consents').findMany({ userId }, { sort: { grantedAt: -1 }, limit: 200 }),
    ctx.store.collection('identities').findMany({ userId }),
  ]);
  const byId = new Map(identities.map((identity) => [identity._id, identity]));
  return consents.map((consent) => dto(ctx, consent, byId));
}

export async function grantConsent(ctx, user, { identityId = null, purpose, providerScope = 'all', disclosureVersion = null }) {
  requireEnum(purpose, CONSENT_PURPOSES, 'purpose');
  if (typeof providerScope !== 'string' || providerScope.length < 1 || providerScope.length > 80) {
    throw badRequest('INVALID_INPUT', 'providerScope is invalid.');
  }
  if (identityId) {
    const identity = await ctx.store.collection('identities').findOne({
      _id: identityId,
      userId: user._id,
      deletedAt: null,
    });
    if (!identity) throw notFound('Identity not found.');
  }
  const existing = await ctx.store.collection('consents').findOne({
    userId: user._id,
    identityId,
    purpose,
    providerScope,
    revokedAt: null,
  });
  if (existing) return dto(ctx, existing);

  const now = ctx.clock().toISOString();
  const consent = {
    _id: crypto.randomUUID(),
    userId: user._id,
    identityId,
    purpose,
    providerScope,
    policyVersion: ctx.config.consentPolicyVersion,
    disclosureVersion,
    grantedAt: now,
    revokedAt: null,
  };
  await ctx.store.collection('consents').insertOne(consent);
  await audit(ctx, {
    actorId: user._id,
    eventType: 'consent.granted',
    targetKind: 'consent',
    targetId: consent._id,
  });
  return dto(ctx, consent);
}

export async function revokeConsent(ctx, user, consentId) {
  const consent = await ctx.store.collection('consents').findOne({ _id: consentId, userId: user._id });
  if (!consent) throw notFound('Consent record not found.');
  if (consent.revokedAt) return dto(ctx, consent);
  const now = ctx.clock().toISOString();
  await ctx.store.collection('consents').updateOne(
    { _id: consent._id, userId: user._id, revokedAt: null },
    { $set: { revokedAt: now } },
  );
  if (consent.purpose === 'recurring_monitor' && consent.identityId) {
    await ctx.store.collection('monitorSubscriptions').updateOne(
      { userId: user._id, identityId: consent.identityId },
      { $set: { enabled: false, status: 'paused', pausedReason: 'CONSENT_REVOKED', nextRunAt: null } },
    );
  }
  await audit(ctx, {
    actorId: user._id,
    eventType: 'consent.revoked',
    targetKind: 'consent',
    targetId: consent._id,
  });
  return dto(ctx, { ...consent, revokedAt: now });
}

export async function hasConsent(ctx, userId, { identityId = null, purpose, providerScope = 'all' }) {
  const consent = await ctx.store.collection('consents').findOne({
    userId,
    identityId,
    purpose,
    revokedAt: null,
    $or: [{ providerScope }, { providerScope: 'all' }],
  });
  return Boolean(consent);
}

export async function assertConsent(ctx, userId, scope) {
  const allowed = await hasConsent(ctx, userId, scope);
  if (!allowed) {
    throw forbidden(
      'CONSENT_REQUIRED',
      `Consent is required before PrivacyGuard can ${scope.purpose === 'external_ai' ? 'send redacted context to an AI provider' : 'perform this external action'}.`,
    );
  }
}
