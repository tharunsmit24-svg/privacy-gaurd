import { badRequest, forbidden, requireEnum } from '../errors.js';
import { verifyPassword } from '../security.js';
import { audit } from './audit.js';
import { accountEmail, accountDto, revokeAllSessions } from './auth.js';

const TIMEZONES = ['Asia/Kolkata', 'UTC', 'Europe/London', 'America/New_York', 'Asia/Singapore', 'Australia/Sydney'];

export async function updateSettings(ctx, user, body) {
  const patch = {};
  if (body.timezone !== undefined) {
    requireEnum(body.timezone, TIMEZONES, 'timezone');
    patch['settings.timezone'] = body.timezone;
  }
  if (body.monitorDefault !== undefined) {
    if (typeof body.monitorDefault !== 'boolean') throw badRequest('INVALID_INPUT', 'monitorDefault must be true or false.');
    patch['settings.monitorDefault'] = body.monitorDefault;
  }
  if (body.emailNotifications !== undefined) {
    if (typeof body.emailNotifications !== 'boolean') throw badRequest('INVALID_INPUT', 'emailNotifications must be true or false.');
    if (body.emailNotifications) {
      if (!ctx.config.smtp.configured) {
        throw forbidden('EMAIL_NOT_CONFIGURED', 'SMTP is not configured, so email alerts cannot be delivered.');
      }
      if (!user.emailVerified) {
        throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your account email before enabling email alerts.');
      }
    }
    patch['settings.emailNotifications'] = body.emailNotifications;
  }
  if (!Object.keys(patch).length) throw badRequest('INVALID_INPUT', 'No supported settings were supplied.');
  await ctx.store.collection('users').updateOne(
    { _id: user._id },
    { $set: { ...patch, updatedAt: ctx.clock().toISOString() } },
  );
  const updated = await ctx.store.collection('users').findOne({ _id: user._id });
  return accountDto(ctx, updated);
}

export async function exportAccount(ctx, user) {
  const [identities, findings, scans, removals, consents, schedules, notifications, events, evidence] =
    await Promise.all([
      ctx.store.collection('identities').findMany({ userId: user._id, deletedAt: null }),
      ctx.store.collection('findings').findMany({ userId: user._id }, { limit: 500 }),
      ctx.store.collection('scans').findMany({ userId: user._id }, { limit: 200 }),
      ctx.store.collection('removals').findMany({ userId: user._id }, { limit: 200 }),
      ctx.store.collection('consents').findMany({ userId: user._id }, { limit: 200 }),
      ctx.store.collection('monitorSubscriptions').findMany({ userId: user._id }),
      ctx.store.collection('notifications').findMany({ userId: user._id }, { limit: 200 }),
      ctx.store.collection('removalEvents').findMany({ userId: user._id }, { limit: 500 }),
      ctx.store.collection('verificationEvidence').findMany({ userId: user._id }, { limit: 200 }),
    ]);

  const exportPayload = {
    exportVersion: 1,
    exportedAt: ctx.clock().toISOString(),
    account: {
      email: accountEmail(ctx, user),
      emailVerified: Boolean(user.emailVerified),
      createdAt: user.createdAt,
      settings: user.settings,
    },
    identities: identities.map((identity) => ({
      id: identity._id,
      type: identity.type,
      maskedValue: identity.maskedValue,
      mode: identity.mode,
      verificationStatus: identity.verificationStatus,
      verifiedAt: identity.verifiedAt,
      createdAt: identity.createdAt,
    })),
    findings: findings.map((finding) => ({
      id: finding._id,
      sourceLabel: finding.sourceLabel,
      provider: finding.provider,
      mode: finding.mode,
      dataClasses: finding.dataClasses,
      severity: finding.severity,
      riskScore: finding.riskScore,
      matchStatus: finding.matchStatus,
      observationStatus: finding.observationStatus,
      firstSeenAt: finding.firstSeenAt,
      lastSeenAt: finding.lastSeenAt,
      completedActions: finding.completedActions || [],
    })),
    scans: scans.map((scan) => ({
      id: scan._id,
      status: scan.status,
      mode: scan.mode,
      trigger: scan.trigger,
      count: scan.count,
      createdAt: scan.createdAt,
      completedAt: scan.completedAt,
      coverageNote: scan.coverageNote,
    })),
    removals: removals.map((removal) => ({
      id: removal._id,
      findingId: removal.findingId,
      status: removal.status,
      channelKey: removal.channelKey,
      createdAt: removal.createdAt,
      updatedAt: removal.updatedAt,
      providerReference: removal.providerReference,
      verificationStatus: removal.verificationStatus,
    })),
    removalEvents: events.map((entry) => ({
      requestId: entry.requestId,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      actorType: entry.actorType,
      reasonCode: entry.reasonCode,
      createdAt: entry.createdAt,
    })),
    verificationEvidence: evidence.map((entry) => ({
      requestId: entry.requestId,
      evidenceType: entry.evidenceType,
      method: entry.method,
      result: entry.result,
      scope: entry.scope,
      checkedAt: entry.checkedAt,
    })),
    consents: consents.map((consent) => ({
      identityId: consent.identityId,
      purpose: consent.purpose,
      providerScope: consent.providerScope,
      policyVersion: consent.policyVersion,
      grantedAt: consent.grantedAt,
      revokedAt: consent.revokedAt,
    })),
    monitoring: schedules.map((schedule) => ({
      identityId: schedule.identityId,
      enabled: schedule.enabled,
      intervalHours: schedule.intervalHours,
      nextRunAt: schedule.nextRunAt,
      lastSuccessAt: schedule.lastSuccessAt,
      status: schedule.status,
    })),
    notifications: notifications.map((notification) => ({
      type: notification.type,
      title: notification.title,
      message: notification.message,
      createdAt: notification.createdAt,
      readAt: notification.readAt,
    })),
    note: 'This export contains no passwords, session tokens, encryption keys or raw leaked records. Masked identifiers are shown as stored.',
  };
  await audit(ctx, {
    actorId: user._id,
    eventType: 'account.exported',
    targetKind: 'account',
    targetId: user._id,
  });
  return exportPayload;
}

const COLLECTIONS = [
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
  'workspaces',
];

export async function deleteAccount(ctx, user, { password, confirmation }) {
  if (confirmation !== 'DELETE MY ACCOUNT') {
    throw badRequest('CONFIRMATION_REQUIRED', 'Type DELETE MY ACCOUNT to confirm.');
  }
  if (!(await verifyPassword(password || '', user.passwordHash))) {
    throw badRequest('REAUTH_FAILED', 'Your password is not correct.');
  }
  await ctx.store.collection('users').updateOne(
    { _id: user._id },
    { $set: { status: 'deleting', updatedAt: ctx.clock().toISOString() } },
  );
  await revokeAllSessions(ctx, user._id);
  const counts = {};
  for (const name of COLLECTIONS) {
    const result = await ctx.store.collection(name).deleteMany({ userId: user._id });
    counts[name] = result.deletedCount;
  }
  await ctx.store.collection('users').deleteOne({ _id: user._id });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'account.deleted',
    targetKind: 'account',
    targetId: user._id,
  });
  return {
    deleted: true,
    counts,
    note: 'PrivacyGuard records were deleted. Copies held by external providers, backups until expiry, or third parties are outside this deletion.',
  };
}
