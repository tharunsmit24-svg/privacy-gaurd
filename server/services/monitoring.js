import crypto from 'node:crypto';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { enqueue, runSchedulerTick } from '../jobs.js';
import { grantConsent, hasConsent, revokeConsent } from './consent.js';
import { getOwnedIdentity, identityDto } from './identities.js';
import { createScan } from './scans.js';
import { audit } from './audit.js';

function scheduleDto(schedule, identity) {
  return {
    id: schedule._id,
    identityId: schedule.identityId,
    identity: identity ? identityDto(identity) : null,
    enabled: Boolean(schedule.enabled),
    mode: schedule.mode,
    intervalHours: schedule.intervalHours,
    providerScope: schedule.providerScope,
    status: schedule.status,
    pausedReason: schedule.pausedReason || null,
    lastRunAt: schedule.lastRunAt || null,
    lastSuccessAt: schedule.lastSuccessAt || null,
    nextRunAt: schedule.nextRunAt || null,
  };
}

export async function listMonitoring(ctx, user) {
  const [schedules, identities] = await Promise.all([
    ctx.store.collection('monitorSubscriptions').findMany({ userId: user._id }),
    ctx.store.collection('identities').findMany({ userId: user._id, deletedAt: null }),
  ]);
  const byId = new Map(identities.map((identity) => [identity._id, identity]));
  const byIdentity = new Map(schedules.map((schedule) => [schedule.identityId, schedule]));
  return {
    workerConfigured: ctx.config.monitoring.enabled,
    defaultIntervalHours: ctx.config.monitoring.defaultIntervalHours,
    items: identities
      .filter((identity) => ['verified', 'demo_verified'].includes(identity.verificationStatus))
      .map((identity) => {
        const schedule = byIdentity.get(identity._id);
        return schedule
          ? scheduleDto(schedule, identity)
          : {
              id: null,
              identityId: identity._id,
              identity: identityDto(identity),
              enabled: false,
              mode: identity.mode,
              intervalHours: ctx.config.monitoring.defaultIntervalHours,
              providerScope: 'all',
              status: 'off',
              pausedReason: null,
              lastRunAt: null,
              lastSuccessAt: null,
              nextRunAt: null,
            };
      }),
  };
}

export async function setMonitoring(ctx, user, identityId, { enabled, intervalHours }) {
  if (typeof enabled !== 'boolean') throw badRequest('INVALID_INPUT', 'enabled must be true or false.');
  if (!ctx.config.monitoring.enabled) {
    throw forbidden('MONITORING_DISABLED', 'Monitoring is disabled by configuration.');
  }
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  if (!['verified', 'demo_verified'].includes(identity.verificationStatus)) {
    throw forbidden('IDENTITY_NOT_VERIFIED', 'Verify this identity before enabling monitoring.');
  }
  const hours = Number(intervalHours || ctx.config.monitoring.defaultIntervalHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    throw badRequest('INVALID_INTERVAL', 'Choose a monitoring interval between 1 and 168 hours.');
  }

  const existing = await ctx.store.collection('monitorSubscriptions').findOne({
    userId: user._id,
    identityId: identity._id,
  });

  if (!enabled) {
    if (existing) {
      await ctx.store.collection('monitorSubscriptions').updateOne(
        { _id: existing._id, userId: user._id },
        { $set: { enabled: false, status: 'paused', nextRunAt: null, pausedReason: 'USER_PAUSED' } },
      );
    }
    return { enabled: false };
  }

  await grantConsent(ctx, user, {
    identityId: identity._id,
    purpose: 'recurring_monitor',
    providerScope: 'all',
    disclosureVersion: 'monitoring-2026-12-08',
  });

  const now = ctx.clock();
  const nextRunAt = new Date(now.getTime() + hours * 3600 * 1000);
  if (existing) {
    await ctx.store.collection('monitorSubscriptions').updateOne(
      { _id: existing._id, userId: user._id },
      {
        $set: {
          enabled: true,
          intervalHours: hours,
          providerScope: 'all',
          status: 'active',
          pausedReason: null,
          nextRunAt,
        },
      },
    );
  } else {
    await ctx.store.collection('monitorSubscriptions').insertOne({
      _id: crypto.randomUUID(),
      userId: user._id,
      identityId: identity._id,
      enabled: true,
      mode: identity.mode,
      intervalHours: hours,
      providerScope: 'all',
      status: 'active',
      pausedReason: null,
      nextRunAt,
      lastRunAt: null,
      lastSuccessAt: null,
      createdAt: now.toISOString(),
    });
  }
  await audit(ctx, {
    actorId: user._id,
    eventType: 'monitor.enabled',
    targetKind: 'identity',
    targetId: identity._id,
  });
  return { enabled: true, intervalHours: hours, nextRunAt: nextRunAt.toISOString() };
}

export async function checkNow(ctx, user, identityId) {
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  const consent = await hasConsent(ctx, user._id, {
    identityId: identity._id,
    purpose: 'recurring_monitor',
    providerScope: 'all',
  });
  if (!consent) throw forbidden('CONSENT_REQUIRED', 'Enable monitoring or grant recurring-check consent first.');
  const { scan } = await createScan(ctx, user, { identityId, trigger: 'monitoring' });
  return scan;
}

export async function cancelMonitoringForIdentity(ctx, user, identityId) {
  const consent = await ctx.store.collection('consents').findOne({
    userId: user._id,
    identityId,
    purpose: 'recurring_monitor',
    revokedAt: null,
  });
  if (consent) await revokeConsent(ctx, user, consent._id);
  await ctx.store.collection('monitorSubscriptions').deleteMany({ userId: user._id, identityId });
}

export async function runMonitoringTick(ctx) {
  return runSchedulerTick(ctx);
}

export async function dueMonitoringCount(ctx, userId) {
  const now = ctx.clock();
  return ctx.store.collection('monitorSubscriptions').countDocuments({
    userId,
    enabled: true,
    nextRunAt: { $lte: now },
  });
}

export async function disableMonitoringForIdentity(ctx, userId, identityId) {
  const existing = await ctx.store.collection('monitorSubscriptions').findOne({ userId, identityId });
  if (!existing) return;
  await ctx.store.collection('monitorSubscriptions').updateOne(
    { _id: existing._id, userId },
    { $set: { enabled: false, status: 'paused', nextRunAt: null, pausedReason: 'IDENTITY_REMOVED' } },
  );
}

export async function pauseMonitoringForUser(ctx, userId, reason) {
  const schedules = await ctx.store.collection('monitorSubscriptions').findMany({ userId, enabled: true });
  for (const schedule of schedules) {
    await ctx.store.collection('monitorSubscriptions').updateOne(
      { _id: schedule._id, userId },
      { $set: { enabled: false, status: 'paused', nextRunAt: null, pausedReason: reason } },
    );
  }
}

export async function enqueueMonitoringJob(ctx, userId, identityId) {
  return enqueue(ctx, {
    kind: 'scan',
    userId,
    identityId,
    targetId: identityId,
    occurrenceKey: `monitor:${identityId}:${Math.floor(ctx.clock().getTime() / 1000)}`,
  });
}

export { notFound };
