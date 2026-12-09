import crypto from 'node:crypto';
import { duplicateKey } from './db.js';
import { audit } from './services/audit.js';
import { createScan } from './services/scans.js';

const MAX_ATTEMPTS = 5;

export async function enqueue(ctx, { kind, userId, identityId = null, targetId, mode = 'demo', occurrenceKey, runAt, maxAttempts = MAX_ATTEMPTS }) {
  const now = ctx.clock();
  const job = {
    _id: crypto.randomUUID(),
    kind,
    userId,
    identityId,
    targetId,
    mode,
    occurrenceKey,
    status: 'queued',
    runAt: runAt || now,
    attempts: 0,
    maxAttempts,
    leaseOwner: null,
    leaseUntil: null,
    fence: 0,
    safeError: null,
    createdAt: now.toISOString(),
    startedAt: null,
    completedAt: null,
  };
  try {
    await ctx.store.collection('jobs').insertOne(job);
    return job;
  } catch (error) {
    if (duplicateKey(error)) {
      const existing = await ctx.store.collection('jobs').findOne({ occurrenceKey });
      if (existing) return existing;
    }
    throw error;
  }
}

async function reclaimExpiredLeases(ctx) {
  const now = ctx.clock();
  const expired = await ctx.store.collection('jobs').findMany({
    status: 'running',
    leaseUntil: { $lt: now },
  }, { limit: 10 });
  for (const job of expired) {
    if (Number(job.attempts) >= Number(job.maxAttempts)) {
      await ctx.store.collection('jobs').updateOne(
        { _id: job._id, status: 'running' },
        { $set: { status: 'failed', safeError: 'LEASE_EXPIRED', leaseUntil: null, completedAt: now.toISOString() } },
      );
    } else {
      await ctx.store.collection('jobs').updateOne(
        { _id: job._id, status: 'running' },
        { $set: { status: 'queued', leaseOwner: null, leaseUntil: null, runAt: now } },
      );
    }
  }
}

export async function claimJob(ctx, workerId) {
  const now = ctx.clock();
  const leaseUntil = new Date(now.getTime() + ctx.config.monitoring.leaseSeconds * 1000);
  return ctx.store.collection('jobs').findOneAndUpdate(
    { status: 'queued', runAt: { $lte: now } },
    {
      $set: { status: 'running', leaseOwner: workerId, leaseUntil, startedAt: now.toISOString(), safeError: null },
      $inc: { attempts: 1, fence: 1 },
    },
    { sort: { runAt: 1 }, returnDocument: 'after' },
  );
}

async function finishJob(ctx, job, error) {
  const now = ctx.clock();
  if (!error) {
    await ctx.store.collection('jobs').updateOne(
      { _id: job._id, fence: job.fence },
      { $set: { status: 'completed', leaseUntil: null, completedAt: now.toISOString(), safeError: null } },
    );
    return;
  }
  const attempts = Number(job.attempts || 1);
  const retryable = error.retryable !== false;
  if (retryable && attempts < Number(job.maxAttempts || MAX_ATTEMPTS)) {
    const backoff = Math.min(60_000, 1000 * 2 ** attempts);
    const jitter = Math.floor(Math.random() * 400);
    const retryAt = new Date(now.getTime() + backoff + jitter);
    await ctx.store.collection('jobs').updateOne(
      { _id: job._id, fence: job.fence },
      {
        $set: {
          status: 'queued',
          leaseOwner: null,
          leaseUntil: null,
          runAt: retryAt,
          safeError: error.code || 'JOB_FAILED',
        },
      },
    );
  } else {
    await ctx.store.collection('jobs').updateOne(
      { _id: job._id, fence: job.fence },
      {
        $set: {
          status: 'failed',
          leaseUntil: null,
          completedAt: now.toISOString(),
          safeError: error.code || 'JOB_FAILED',
        },
      },
    );
  }
}

export async function handleJob(ctx, job) {
  if (job.kind === 'scan') {
    const { processScanJob } = await import('./services/scans.js');
    await processScanJob(ctx, job);
    return;
  }
  if (job.kind === 'removal_submit') {
    const { processRemovalSubmit } = await import('./services/removals.js');
    await processRemovalSubmit(ctx, job);
    return;
  }
  if (job.kind === 'removal_verify') {
    const { processRemovalVerify } = await import('./services/removals.js');
    await processRemovalVerify(ctx, job);
    return;
  }
  throw Object.assign(new Error(`Unknown job kind ${job.kind}`), { code: 'UNKNOWN_JOB', retryable: false });
}

export async function processJobsOnce(ctx, { workerId = `worker-${process.pid}`, limit = 5 } = {}) {
  await reclaimExpiredLeases(ctx);
  let processed = 0;
  for (let index = 0; index < limit; index += 1) {
    const job = await claimJob(ctx, workerId);
    if (!job) break;
    processed += 1;
    try {
      await handleJob(ctx, job);
      await finishJob(ctx, job, null);
    } catch (error) {
      ctx.logger.warn(`Job ${job.kind} ${job._id} failed: ${error.code || error.message}`);
      await finishJob(ctx, job, error);
    }
  }
  return processed;
}

export async function runSchedulerTick(ctx) {
  if (!ctx.config.monitoring.enabled) return 0;
  const now = ctx.clock();
  const due = await ctx.store.collection('monitorSubscriptions').findMany(
    { enabled: true, nextRunAt: { $lte: now } },
    { sort: { nextRunAt: 1 }, limit: 10 },
  );
  let started = 0;
  for (const subscription of due) {
    const intervalMs = Math.max(1, Number(subscription.intervalHours || 24)) * 3600 * 1000;
    const claimed = await ctx.store.collection('monitorSubscriptions').findOneAndUpdate(
      { _id: subscription._id, enabled: true, nextRunAt: subscription.nextRunAt },
      {
        $set: {
          lastRunAt: now.toISOString(),
          nextRunAt: new Date(now.getTime() + intervalMs),
        },
      },
      { returnDocument: 'after' },
    );
    if (!claimed) continue;

    const identity = await ctx.store.collection('identities').findOne({
      _id: subscription.identityId,
      userId: subscription.userId,
      deletedAt: null,
    });
    const user = await ctx.store.collection('users').findOne({ _id: subscription.userId });
    if (!identity || !user || user.status !== 'active' || identity.verificationStatus === 'revoked') {
      await ctx.store.collection('monitorSubscriptions').updateOne(
        { _id: subscription._id },
        { $set: { enabled: false, status: 'blocked', pausedReason: 'IDENTITY_UNAVAILABLE' } },
      );
      continue;
    }
    try {
      await createScan(ctx, user, {
        identityId: identity._id,
        providerIds: subscription.providerScope === 'all' ? [] : [subscription.providerScope],
        trigger: 'monitoring',
      });
      started += 1;
      await ctx.store.collection('monitorSubscriptions').updateOne(
        { _id: subscription._id },
        { $set: { lastSuccessAt: now.toISOString(), status: 'active' } },
      );
    } catch (error) {
      const blocked = ['CONSENT_REQUIRED', 'IDENTITY_NOT_VERIFIED', 'PROVIDER_NOT_CONFIGURED', 'NO_PROVIDER_FOR_IDENTITY', 'SCAN_IN_PROGRESS'];
      if (blocked.includes(error.code)) {
        await ctx.store.collection('monitorSubscriptions').updateOne(
          { _id: subscription._id },
          {
            $set: {
              enabled: false,
              status: 'blocked',
              pausedReason: error.code,
            },
          },
        );
        await audit(ctx, {
          actorId: subscription.userId,
          eventType: 'monitor.blocked',
          targetKind: 'monitorSubscription',
          targetId: subscription._id,
          outcome: error.code,
        });
      } else {
        ctx.logger.warn(`Monitor ${subscription._id} could not start a scan: ${error.code || error.message}`);
      }
    }
  }
  return started;
}

function daysAgo(date, days) {
  return new Date(date.getTime() - days * 24 * 60 * 60 * 1000);
}

/**
 * Application-level retention. Mongo TTL indexes handle sessions, challenges and
 * audit events in the primary store, but the file store ignores TTL options and
 * legacy ISO-string dates are not TTL-eligible, so this runs on every store.
 */
export async function pruneExpiredData(ctx) {
  const now = ctx.clock();
  const nowIso = now.toISOString();
  const idleCutoff = new Date(now.getTime() - ctx.config.sessionIdleMinutes * 60 * 1000);
  const counts = {};

  const sessions = ctx.store.collection('sessions');
  counts.sessions = (await sessions.deleteMany({ expiresAt: { $lt: now } })).deletedCount;
  counts.sessions += (await sessions.deleteMany({ expiresAt: { $lt: nowIso } })).deletedCount;
  counts.sessions += (await sessions.deleteMany({ lastSeenAt: { $lt: idleCutoff.toISOString() } })).deletedCount;

  const challenges = ctx.store.collection('verificationChallenges');
  counts.verificationChallenges = (await challenges.deleteMany({ expiresAt: { $lt: now } })).deletedCount;
  counts.verificationChallenges += (await challenges.deleteMany({ expiresAt: { $lt: nowIso } })).deletedCount;

  const auditCutoff = daysAgo(now, ctx.config.retention.auditDays);
  const audit = ctx.store.collection('auditEvents');
  counts.auditEvents = (await audit.deleteMany({ createdAt: { $lt: auditCutoff } })).deletedCount;
  counts.auditEvents += (await audit.deleteMany({ createdAt: { $lt: auditCutoff.toISOString() } })).deletedCount;

  const jobCutoff = daysAgo(now, ctx.config.retention.jobDays).toISOString();
  counts.jobs = (
    await ctx.store.collection('jobs').deleteMany({
      status: { $in: ['completed', 'failed'] },
      completedAt: { $lt: jobCutoff },
    })
  ).deletedCount;

  const notificationCutoff = daysAgo(now, ctx.config.retention.notificationDays).toISOString();
  counts.notifications = (
    await ctx.store.collection('notifications').deleteMany({ createdAt: { $lt: notificationCutoff } })
  ).deletedCount;

  if (ctx.config.logLevel === 'debug') ctx.logger.info(`Retention prune: ${JSON.stringify(counts)}`);
  return counts;
}

let nextPruneAt = 0;

/** Runs at most once per configured interval per process. Safe to call from every worker. */
export async function maybePrune(ctx) {
  const now = Date.now();
  if (now < nextPruneAt) return null;
  nextPruneAt = now + ctx.config.retention.pruneIntervalHours * 60 * 60 * 1000;
  return pruneExpiredData(ctx);
}

export function startWorkerLoop(ctx, { workerId = `worker-${process.pid}`, onTick } = {}) {
  let running = false;
  let stopped = false;
  let ticks = 0;
  let active = Promise.resolve();
  const run = async () => {
    try {
      await processJobsOnce(ctx, { workerId });
      ticks += 1;
      if (ticks % 5 === 0) {
        await runSchedulerTick(ctx);
        await maybePrune(ctx);
      }
      if (onTick) onTick();
    } catch (error) {
      ctx.logger.warn(`Worker tick failed: ${error.message}`);
    }
  };
  const tick = () => {
    if (running || stopped) return;
    running = true;
    active = run().finally(() => {
      running = false;
    });
  };
  const timer = setInterval(tick, ctx.config.monitoring.pollMs);
  timer.unref?.();
  setTimeout(tick, 50).unref?.();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      // Let an in-flight job finish (bounded by provider timeouts) before closing the store.
      await active;
    },
  };
}
