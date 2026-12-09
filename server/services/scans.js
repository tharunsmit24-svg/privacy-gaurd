import crypto from 'node:crypto';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { providerList, publicProviderDto } from '../providers.js';
import { SEVERITY_ORDER, actionsForClasses, assessRisk } from '../risk.js';
import { enqueue } from '../jobs.js';
import { audit } from './audit.js';
import { hasConsent } from './consent.js';
import { decryptIdentity, getOwnedIdentity } from './identities.js';
import { createNotification } from './notifications.js';

const ACTIVE_STATUSES = ['queued', 'running'];

export function scanDto(scan) {
  return {
    id: scan._id,
    identityId: scan.identityId,
    mode: scan.mode,
    trigger: scan.trigger,
    status: scan.status,
    providers: (scan.providerResults || []).map((result) => ({
      provider: result.provider,
      name: result.name,
      status: result.status,
      count: result.count || 0,
      errorCode: result.errorCode || null,
      coverageNote: result.coverageNote || '',
      checkedAt: result.checkedAt || null,
    })),
    count: scan.count || 0,
    createdAt: scan.createdAt,
    startedAt: scan.startedAt || null,
    completedAt: scan.completedAt || null,
    coverageNote: scan.coverageNote || '',
    safeErrorCode: scan.safeErrorCode || null,
  };
}

export async function listProviders(ctx) {
  return providerList(ctx).map((provider) => publicProviderDto(ctx, provider));
}

export async function createScan(ctx, user, { identityId, providerIds = [], trigger = 'manual', idempotencyKey = null }) {
  if (!['manual', 'monitoring'].includes(trigger)) throw badRequest('INVALID_INPUT', 'Unknown scan trigger.');
  const identity = await getOwnedIdentity(ctx, user._id, identityId);
  if (!['verified', 'demo_verified'].includes(identity.verificationStatus)) {
    throw forbidden('IDENTITY_NOT_VERIFIED', 'Verify ownership of this identity before scanning.');
  }
  if (idempotencyKey) {
    const existing = await ctx.store.collection('scans').findOne({ userId: user._id, idempotencyKey });
    if (existing) return { scan: scanDto(existing), reused: true };
  }

  const available = providerList(ctx).filter((provider) => provider.types.includes(identity.type));
  const requested = providerIds.length ? available.filter((provider) => providerIds.includes(provider.id)) : available;
  if (!requested.length) {
    throw conflict(
      'NO_PROVIDER_FOR_IDENTITY',
      identity.mode === 'demo'
        ? 'No demo provider supports this identity type.'
        : 'No live provider is configured for this identity type. Live scanning stays disabled until an approved provider is configured.',
    );
  }
  const enabled = requested.filter((provider) => {
    if (provider.id === 'demo-source') return identity.mode === 'demo';
    return provider.mode === 'live' && ctx.config.breach.configured && ctx.config.breach.liveEnabled;
  });
  if (!enabled.length) {
    throw conflict(
      'PROVIDER_NOT_CONFIGURED',
      'The selected provider is not configured. Demo identities use the synthetic source; live email checks need HIBP credentials and LIVE_SCAN_ENABLED=true.',
    );
  }

  const purpose = trigger === 'monitoring' ? 'recurring_monitor' : 'manual_scan';
  for (const provider of enabled) {
    const allowed = await hasConsent(ctx, user._id, {
      identityId: identity._id,
      purpose,
      providerScope: provider.id,
    });
    if (!allowed) {
      throw forbidden(
        'CONSENT_REQUIRED',
        `Grant consent for ${provider.name} before scanning this identity.`,
      );
    }
  }

  const active = await ctx.store.collection('scans').findOne({
    userId: user._id,
    identityId: identity._id,
    status: { $in: ACTIVE_STATUSES },
  });
  if (active) throw conflict('SCAN_IN_PROGRESS', 'A scan is already queued or running for this identity.', { scanId: active._id });

  const now = ctx.clock().toISOString();
  const scan = {
    _id: crypto.randomUUID(),
    userId: user._id,
    identityId: identity._id,
    mode: identity.mode === 'demo' ? 'demo' : 'live',
    trigger,
    status: 'queued',
    providers: enabled.map((provider) => provider.id),
    providerResults: [],
    count: 0,
    idempotencyKey: idempotencyKey || `scan:${crypto.randomUUID()}`,
    createdAt: now,
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    coverageNote: '',
    safeErrorCode: null,
  };
  await ctx.store.collection('scans').insertOne(scan);
  await enqueue(ctx, {
    kind: 'scan',
    userId: user._id,
    identityId: identity._id,
    targetId: scan._id,
    mode: scan.mode,
    occurrenceKey: `scan:${scan._id}`,
    runAt: new Date(ctx.clock().getTime()),
  });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'scan.queued',
    targetKind: 'scan',
    targetId: scan._id,
  });
  return { scan: scanDto(scan), reused: false };
}

export async function getScan(ctx, user, scanId) {
  const scan = await ctx.store.collection('scans').findOne({ _id: scanId, userId: user._id });
  if (!scan) throw notFound('Scan not found.');
  return scanDto(scan);
}

export async function listScans(ctx, user, { limit = 10 } = {}) {
  const scans = await ctx.store
    .collection('scans')
    .findMany({ userId: user._id }, { sort: { createdAt: -1 }, limit: Math.min(50, limit) });
  return scans.map(scanDto);
}

export async function cancelScan(ctx, user, scanId) {
  const scan = await ctx.store.collection('scans').findOne({ _id: scanId, userId: user._id });
  if (!scan) throw notFound('Scan not found.');
  if (!ACTIVE_STATUSES.includes(scan.status)) {
    throw conflict('INVALID_TRANSITION', 'This scan has already finished.');
  }
  await ctx.store.collection('scans').updateOne(
    { _id: scan._id, userId: user._id },
    { $set: { status: 'cancelled', completedAt: ctx.clock().toISOString() } },
  );
  await ctx.store.collection('jobs').updateOne(
    { userId: user._id, kind: 'scan', targetId: scan._id, status: 'queued' },
    { $set: { status: 'cancelled', completedAt: ctx.clock().toISOString() } },
  );
  await audit(ctx, {
    actorId: user._id,
    eventType: 'scan.cancelled',
    targetKind: 'scan',
    targetId: scan._id,
  });
  return { cancelled: true };
}

function findingKey(scan, provider, recordKey) {
  return {
    userId: scan.userId,
    identityId: scan.identityId,
    mode: scan.mode,
    provider,
    providerRecordKey: recordKey,
  };
}

async function upsertFinding(ctx, { scan, identity, provider, normalized }) {
  const risk = assessRisk({ dataClasses: normalized.dataClasses });
  const now = ctx.clock().toISOString();
  const filter = findingKey(scan, provider.id, normalized.providerRecordKey);
  const existing = await ctx.store.collection('findings').findOne(filter);

  if (existing) {
    const severityIncreased =
      (SEVERITY_ORDER[risk.severity] || 0) > (SEVERITY_ORDER[existing.severity] || 0);
    await ctx.store.collection('findings').updateOne(
      { _id: existing._id },
      {
        $set: {
          lastSeenAt: now,
          observationStatus: 'observed',
          dataClasses: normalized.dataClasses,
          severity: risk.severity,
          riskScore: risk.score,
          riskPolicyVersion: risk.policyVersion,
          sourceLabel: normalized.sourceLabel,
          sourceReliability: normalized.sourceReliability,
          matchStatus: normalized.matchStatus,
          matchMethod: normalized.matchMethod,
          coverageNote: normalized.coverageNote || '',
        },
      },
    );
    if (severityIncreased) {
      await createNotification(ctx, {
        userId: scan.userId,
        eventKey: `finding:${existing._id}:severity:${risk.severity}`,
        type: 'severity_increased',
        title: 'A monitored exposure increased in severity',
        message: `${normalized.sourceLabel} now includes ${normalized.dataClasses.join(', ')}. Open your findings to review it.`,
        targetId: existing._id,
      });
    }
    return { created: false, id: existing._id };
  }

  const findingId = crypto.randomUUID();
  await ctx.store.collection('findings').insertOne({
    _id: findingId,
    ...filter,
    identityType: identity.type,
    maskedValue: identity.maskedValue,
    sourceLabel: normalized.sourceLabel,
    breachDate: normalized.breachDate || null,
    dataClasses: normalized.dataClasses,
    matchStatus: normalized.matchStatus,
    matchMethod: normalized.matchMethod,
    sourceReliability: normalized.sourceReliability,
    severity: risk.severity,
    riskScore: risk.score,
    riskPolicyVersion: risk.policyVersion,
    observationStatus: 'observed',
    coverageNote: normalized.coverageNote || '',
    completedActions: [],
    firstSeenAt: now,
    lastSeenAt: now,
  });
  await createNotification(ctx, {
    userId: scan.userId,
    eventKey: `finding:${findingId}:new`,
    type: 'new_exposure',
    title: 'A new exposure was found',
    message: `${normalized.sourceLabel}: ${normalized.dataClasses.join(', ')} (${risk.severity} severity). Open findings for details.`,
    targetId: findingId,
  });
  return { created: true, id: findingId };
}

export async function processScanJob(ctx, job) {
  const scan = await ctx.store.collection('scans').findOne({ _id: job.targetId });
  if (!scan || scan.status === 'cancelled' || scan.status === 'completed') return;

  const now = ctx.clock().toISOString();
  await ctx.store.collection('scans').updateOne(
    { _id: scan._id, status: 'queued' },
    { $set: { status: 'running', startedAt: now } },
  );

  const user = await ctx.store.collection('users').findOne({ _id: scan.userId });
  const identity = await ctx.store.collection('identities').findOne({
    _id: scan.identityId,
    userId: scan.userId,
    deletedAt: null,
  });
  const fail = async (code, message) => {
    await ctx.store.collection('scans').updateOne(
      { _id: scan._id },
      { $set: { status: 'failed', safeErrorCode: code, coverageNote: message, completedAt: ctx.clock().toISOString() } },
    );
  };
  if (!user || user.status !== 'active') return fail('ACCOUNT_UNAVAILABLE', 'The account is no longer active.');
  if (!identity) return fail('IDENTITY_REMOVED', 'The identity was removed before the scan ran.');

  const purpose = scan.trigger === 'monitoring' ? 'recurring_monitor' : 'manual_scan';
  const available = providerList(ctx).filter((provider) => scan.providers.includes(provider.id));
  const consented = [];
  for (const provider of available) {
    if (
      await hasConsent(ctx, scan.userId, {
        identityId: identity._id,
        purpose,
        providerScope: provider.id,
      })
    ) {
      consented.push(provider);
    }
  }
  if (!consented.length) {
    await ctx.store.collection('scans').updateOne(
      { _id: scan._id },
      {
        $set: {
          status: 'cancelled',
          safeErrorCode: 'CONSENT_REVOKED',
          coverageNote: 'Consent was revoked before the scan ran, so no external check was made.',
          completedAt: ctx.clock().toISOString(),
        },
      },
    );
    return;
  }

  const value = await decryptIdentity(ctx, identity);
  const providerResults = [];
  let successCount = 0;
  let totalFindings = 0;

  for (const provider of available) {
    if (!consented.includes(provider)) {
      providerResults.push({
        provider: provider.id,
        name: provider.name,
        status: 'unsupported',
        errorCode: 'CONSENT_REVOKED',
        count: 0,
        coverageNote: 'Consent was revoked for this provider.',
      });
      continue;
    }
    try {
      const result = await provider.scan({
        identity: { ...identity, normalizedValue: value },
        userId: scan.userId,
        context: { mode: scan.mode, trigger: scan.trigger },
      });
      const keys = [];
      for (const normalized of result.findings) {
        const saved = await upsertFinding(ctx, { scan, identity, provider, normalized });
        keys.push(normalized.providerRecordKey);
        totalFindings += 1;
        void saved;
      }
      const observed = await ctx.store.collection('findings').findMany({
        userId: scan.userId,
        identityId: identity._id,
        provider: provider.id,
        mode: scan.mode,
        observationStatus: 'observed',
      });
      for (const finding of observed) {
        if (!keys.includes(finding.providerRecordKey)) {
          await ctx.store.collection('findings').updateOne(
            { _id: finding._id },
            { $set: { observationStatus: 'not_observed' } },
          );
        }
      }
      successCount += 1;
      providerResults.push({
        provider: provider.id,
        name: provider.name,
        status: result.status,
        count: result.findings.length,
        checkedAt: result.checkedAt,
        coverageNote: result.coverageNote,
      });
    } catch (error) {
      providerResults.push({
        provider: provider.id,
        name: provider.name,
        status: 'unavailable',
        errorCode: error.code || 'PROVIDER_ERROR',
        count: 0,
        retryable: Boolean(error.retryable),
        retryAfterSeconds: error.retryAfterSeconds || null,
        coverageNote:
          error.code === 'LIVE_SCAN_DISABLED'
            ? 'Live scanning is disabled by configuration.'
            : 'The provider could not complete this check. This is not evidence that no exposure exists.',
      });
    }
  }

  const status = successCount === available.length ? 'completed' : successCount > 0 ? 'partial' : 'failed';
  const coverageNote =
    status === 'completed'
      ? 'All selected providers responded. Coverage is limited to those sources.'
      : status === 'partial'
        ? 'Some providers failed. Missing results are not evidence of safety.'
        : 'No provider completed. No conclusion about exposure can be drawn.';
  await ctx.store.collection('scans').updateOne(
    { _id: scan._id },
    {
      $set: {
        status,
        providerResults,
        count: totalFindings,
        coverageNote,
        completedAt: ctx.clock().toISOString(),
        safeErrorCode: status === 'failed' ? 'PROVIDER_UNAVAILABLE' : null,
      },
    },
  );
  await audit(ctx, {
    actorId: scan.userId,
    eventType: 'scan.completed',
    targetKind: 'scan',
    targetId: scan._id,
    outcome: status,
  });
}

function assertSeverityFilter(severity) {
  if (severity && !['low', 'medium', 'high', 'critical', 'unassessed'].includes(severity)) {
    throw badRequest('INVALID_INPUT', 'Unknown severity filter.');
  }
}

export function findingDto(ctx, finding, identity = null) {
  const risk = assessRisk({ dataClasses: finding.dataClasses });
  return {
    id: finding._id,
    identityId: finding.identityId,
    identityType: identity?.type || finding.identityType || 'email',
    identityMasked: identity?.maskedValue || finding.maskedValue,
    identityMode: identity?.mode || finding.mode,
    provider: finding.provider,
    providerName: finding.provider === 'hibp' ? 'Have I Been Pwned' : 'PrivacyGuard demo source',
    mode: finding.mode,
    sourceLabel: finding.sourceLabel,
    dataClasses: finding.dataClasses,
    severity: finding.severity,
    riskScore: finding.riskScore ?? risk.score,
    severityRationale: risk.rationale,
    matchStatus: finding.matchStatus,
    matchMethod: finding.matchMethod,
    sourceReliability: finding.sourceReliability,
    observationStatus: finding.observationStatus,
    breachDate: finding.breachDate,
    firstSeenAt: finding.firstSeenAt,
    lastSeenAt: finding.lastSeenAt,
    policyVersion: finding.riskPolicyVersion || risk.policyVersion,
    coverageNote: finding.coverageNote || '',
    actions: actionsForClasses(finding.dataClasses),
    completedActions: finding.completedActions || [],
    removalEligible: finding.mode === 'demo' && finding.provider === 'demo-source',
    removalNote:
      finding.mode === 'demo' && finding.provider === 'demo-source'
        ? 'App-owned synthetic source. An approved request can remove this fictional record and the removal can be verified.'
        : 'This source has no authorised automated removal channel. Use the provider’s official process or an official reporting route.',
  };
}

export async function listFindings(ctx, user, filters = {}) {
  assertSeverityFilter(filters.severity);
  const all = await ctx.store
    .collection('findings')
    .findMany({ userId: user._id }, { sort: { lastSeenAt: -1 }, limit: 300 });
  const identities = await ctx.store.collection('identities').findMany({ userId: user._id });
  const identityById = new Map(identities.map((identity) => [identity._id, identity]));
  const search = String(filters.search || '').trim().toLowerCase();

  const filtered = all.filter((finding) => {
    if (filters.severity && finding.severity !== filters.severity) return false;
    if (filters.identityId && finding.identityId !== filters.identityId) return false;
    if (filters.mode && finding.mode !== filters.mode) return false;
    if (filters.status && finding.observationStatus !== filters.status) return false;
    if (search) {
      const haystack = [finding.sourceLabel, finding.maskedValue, finding.provider, ...(finding.dataClasses || [])]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });

  return {
    items: filtered.map((finding) => findingDto(ctx, finding, identityById.get(finding.identityId))),
    total: filtered.length,
    nextCursor: null,
  };
}

export async function getFinding(ctx, user, findingId) {
  const finding = await ctx.store.collection('findings').findOne({ _id: findingId, userId: user._id });
  if (!finding) throw notFound('Finding not found.');
  const identity = await ctx.store.collection('identities').findOne({ _id: finding.identityId, userId: user._id });
  return findingDto(ctx, finding, identity);
}

export async function markFindingAction(ctx, user, findingId, actionId, done) {
  if (typeof done !== 'boolean') throw badRequest('INVALID_INPUT', 'done must be true or false.');
  const finding = await ctx.store.collection('findings').findOne({ _id: findingId, userId: user._id });
  if (!finding) throw notFound('Finding not found.');
  const allowed = new Set(actionsForClasses(finding.dataClasses).map((action) => action.id));
  if (!allowed.has(actionId)) throw badRequest('INVALID_ACTION', 'That action does not apply to this finding.');
  const completed = new Set(finding.completedActions || []);
  if (done) completed.add(actionId);
  else completed.delete(actionId);
  await ctx.store.collection('findings').updateOne(
    { _id: finding._id, userId: user._id },
    { $set: { completedActions: [...completed] } },
  );
  await audit(ctx, {
    actorId: user._id,
    eventType: 'finding.action_updated',
    targetKind: 'finding',
    targetId: finding._id,
  });
  return getFinding(ctx, user, findingId);
}

export async function dashboard(ctx, user) {
  const [findings, scans, identities, removals, notifications, schedules] = await Promise.all([
    ctx.store.collection('findings').findMany({ userId: user._id }, { sort: { lastSeenAt: -1 }, limit: 300 }),
    ctx.store.collection('scans').findMany({ userId: user._id }, { sort: { createdAt: -1 }, limit: 5 }),
    ctx.store.collection('identities').findMany({ userId: user._id, deletedAt: null }),
    ctx.store.collection('removals').findMany({ userId: user._id }, { sort: { createdAt: -1 }, limit: 100 }),
    ctx.store.collection('notifications').countDocuments({ userId: user._id, readAt: null }),
    ctx.store.collection('monitorSubscriptions').findMany({ userId: user._id }),
  ]);

  const observed = findings.filter((finding) => finding.observationStatus === 'observed');
  const highPriority = observed
    .filter((finding) => ['high', 'critical'].includes(finding.severity))
    .sort((left, right) => (right.riskScore || 0) - (left.riskScore || 0));
  const lastScan = scans[0] || null;
  const verifiedRemovals = removals.filter((removal) => removal.status === 'verified_removed');
  const pendingRemovals = removals.filter((removal) =>
    ['draft', 'approved', 'queued', 'submitted', 'provider_reported_removed'].includes(removal.status),
  );
  const activeMonitoring = schedules.filter((schedule) => schedule.enabled);
  const nextRun = activeMonitoring
    .map((schedule) => schedule.nextRunAt)
    .filter(Boolean)
    .sort()[0] || null;

  return {
    mode: ctx.config.breach.configured && ctx.config.breach.liveEnabled ? 'live-capable' : 'demo',
    counts: {
      openFindings: observed.length,
      highCritical: highPriority.length,
      verifiedIdentities: identities.filter((identity) => ['verified', 'demo_verified'].includes(identity.verificationStatus)).length,
      pendingIdentities: identities.filter((identity) => identity.verificationStatus === 'pending').length,
      verifiedRemovals: verifiedRemovals.length,
      pendingRemovals: pendingRemovals.length,
      unreadNotifications: notifications,
      monitoredIdentities: activeMonitoring.length,
    },
    lastScan: lastScan ? scanDto(lastScan) : null,
    nextMonitorRunAt: nextRun,
    priorityFindings: highPriority.slice(0, 4).map((finding) => findingDto(ctx, finding)),
    recentScans: scans.map(scanDto),
    monitoringEnabled: ctx.config.monitoring.enabled,
    providers: await listProviders(ctx),
  };
}
