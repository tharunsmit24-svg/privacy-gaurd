import crypto from 'node:crypto';
import { AppError, badRequest, conflict, forbidden, notFound, requireString } from '../errors.js';
import { sha256Base64, verifyPassword } from '../security.js';
import { enqueue } from '../jobs.js';
import { audit } from './audit.js';
import { grantConsent, hasConsent } from './consent.js';
import { createNotification } from './notifications.js';

export const REMOVAL_STATUSES = [
  'draft',
  'approved',
  'queued',
  'submitted',
  'acknowledged',
  'provider_reported_removed',
  'verified_removed',
  'manual_action_required',
  'unsupported',
  'rejected',
  'failed',
  'cancelled',
  'verification_unavailable',
];

export const ALLOWED_TRANSITIONS = {
  draft: ['approved', 'cancelled', 'unsupported'],
  approved: ['queued', 'cancelled'],
  queued: ['submitted', 'failed', 'cancelled'],
  submitted: ['acknowledged', 'failed', 'verification_unavailable'],
  acknowledged: ['provider_reported_removed', 'rejected', 'failed', 'verification_unavailable'],
  provider_reported_removed: ['verified_removed', 'failed', 'verification_unavailable'],
  verified_removed: [],
  manual_action_required: ['cancelled'],
  unsupported: [],
  rejected: [],
  failed: [],
  cancelled: [],
  verification_unavailable: [],
};

export const STATUS_LABELS = {
  draft: 'Draft — needs your approval',
  approved: 'Approved — ready to submit',
  queued: 'Queued for the authorised source',
  submitted: 'Submitted to the source',
  acknowledged: 'Acknowledged by the source',
  provider_reported_removed: 'Reported removed — awaiting verification',
  verified_removed: 'Verified removed at source',
  manual_action_required: 'Manual action required',
  unsupported: 'Removal not supported',
  rejected: 'Rejected by the source',
  failed: 'Failed',
  cancelled: 'Cancelled',
  verification_unavailable: 'Unable to verify',
};

export function canTransition(from, to) {
  return (ALLOWED_TRANSITIONS[from] || []).includes(to);
}

function draftTemplate({ finding, identityMasked }) {
  return [
    'To: PrivacyGuard demo source (synthetic, app-owned)',
    'Subject: Request for review and removal of exposed personal information',
    '',
    `This request concerns the synthetic record "${finding.providerRecordKey}" reported by "${finding.sourceLabel}".`,
    `The affected account holder is shown in this account as ${identityMasked}.`,
    `Data categories involved: ${(finding.dataClasses || []).join(', ')}.`,
    finding.breachDate ? `The record is dated ${String(finding.breachDate).slice(0, 10)}.` : '',
    '',
    'Please review this record and remove or unpublish it where the source supports removal, then confirm the outcome.',
    'Reply through the PrivacyGuard account that created this request.',
    '',
    'This is a synthetic demonstration record. No real person or third-party system is involved.',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function draftHash(text) {
  return sha256Base64(`draft:v1:${text}`);
}

async function event(ctx, removal, { fromStatus, toStatus, actorType = 'user', reasonCode = null, evidenceId = null }) {
  await ctx.store.collection('removalEvents').insertOne({
    _id: crypto.randomUUID(),
    userId: removal.userId,
    requestId: removal._id,
    fromStatus,
    toStatus,
    actorType,
    reasonCode,
    evidenceId,
    createdAt: ctx.clock().toISOString(),
  });
}

export async function transition(ctx, removal, toStatus, { actorType = 'system', reasonCode = null, evidenceId = null } = {}) {
  if (!canTransition(removal.status, toStatus)) {
    throw conflict(
      'INVALID_TRANSITION',
      `A request in "${STATUS_LABELS[removal.status] || removal.status}" cannot move to "${STATUS_LABELS[toStatus] || toStatus}".`,
    );
  }
  const now = ctx.clock().toISOString();
  await ctx.store.collection('removals').updateOne(
    { _id: removal._id, userId: removal.userId, status: removal.status },
    { $set: { status: toStatus, updatedAt: now } },
  );
  await event(ctx, removal, { fromStatus: removal.status, toStatus, actorType, reasonCode, evidenceId });
  return { ...removal, status: toStatus, updatedAt: now };
}

export async function createRemoval(ctx, user, { findingId }) {
  const finding = await ctx.store.collection('findings').findOne({ _id: findingId, userId: user._id });
  if (!finding) throw notFound('Finding not found.');

  if (!(finding.mode === 'demo' && finding.provider === 'demo-source')) {
    throw new AppError(
      409,
      'REMOVAL_UNSUPPORTED',
      'This source has no authorised automated removal channel. Use the source’s official privacy process, or report through an official route.',
      {
        guidance: {
          actionType: 'manual-escalation',
          steps: [
            'Use the organisation’s official privacy or support page. Never contact anyone through details found in leaked data.',
            'In India you can report suspected cyber fraud at cybercrime.gov.in. This is user-controlled reporting, not an automated takedown.',
            'Keep a copy of what you sent and the date. A request is not proof of removal.',
          ],
          reportUrl: 'https://cybercrime.gov.in/',
        },
      },
    );
  }

  const active = await ctx.store.collection('removals').findOne({
    userId: user._id,
    findingId,
    status: { $in: ['draft', 'approved', 'queued', 'submitted', 'provider_reported_removed'] },
  });
  if (active) return { removal: await removalDto(ctx, user, active), reused: true };

  const text = draftTemplate({ finding, identityMasked: finding.maskedValue });
  const now = ctx.clock().toISOString();
  const removal = {
    _id: crypto.randomUUID(),
    userId: user._id,
    findingId,
    identityId: finding.identityId,
    mode: finding.mode,
    actionType: 'source-removal',
    channelKey: 'demo-source',
    status: 'draft',
    contentVersion: 1,
    contentHash: draftHash(text),
    safeDraft: text,
    approval: null,
    providerReference: null,
    verificationStatus: 'not-checked',
    createdAt: now,
    updatedAt: now,
  };
  await ctx.store.collection('removals').insertOne(removal);
  await event(ctx, removal, { fromStatus: null, toStatus: 'draft', actorType: 'user', reasonCode: 'CREATED' });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'removal.created',
    targetKind: 'removal',
    targetId: removal._id,
  });
  return { removal: await removalDto(ctx, user, removal), reused: false };
}

export async function removalDto(ctx, user, removal) {
  const [finding, events, evidence] = await Promise.all([
    ctx.store.collection('findings').findOne({ _id: removal.findingId, userId: user._id }),
    ctx.store.collection('removalEvents').findMany(
      { userId: user._id, requestId: removal._id },
      { sort: { createdAt: 1 } },
    ),
    ctx.store.collection('verificationEvidence').findMany({ userId: user._id, requestId: removal._id }),
  ]);
  return {
    id: removal._id,
    findingId: removal.findingId,
    mode: removal.mode,
    status: removal.status,
    statusLabel: STATUS_LABELS[removal.status] || removal.status,
    actionType: removal.actionType,
    channelKey: removal.channelKey,
    contentVersion: removal.contentVersion,
    contentHash: removal.contentHash,
    draft: removal.safeDraft,
    approval: removal.approval,
    providerReference: removal.providerReference,
    verificationStatus: removal.verificationStatus,
    createdAt: removal.createdAt,
    updatedAt: removal.updatedAt,
    finding: finding
      ? {
          id: finding._id,
          sourceLabel: finding.sourceLabel,
          maskedValue: finding.maskedValue,
          dataClasses: finding.dataClasses,
          severity: finding.severity,
          observationStatus: finding.observationStatus,
        }
      : null,
    timeline: events.map((entry) => ({
      id: entry._id,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      toLabel: STATUS_LABELS[entry.toStatus] || entry.toStatus,
      actorType: entry.actorType,
      reasonCode: entry.reasonCode,
      createdAt: entry.createdAt,
    })),
    evidence: evidence.map((entry) => ({
      id: entry._id,
      evidenceType: entry.evidenceType,
      method: entry.method,
      result: entry.result,
      scope: entry.scope,
      checkedAt: entry.checkedAt,
      reference: entry.safeReference,
    })),
    demo: removal.mode === 'demo',
    submissionSupported: removal.mode === 'demo',
  };
}

export async function getRemoval(ctx, user, removalId) {
  const removal = await ctx.store.collection('removals').findOne({ _id: removalId, userId: user._id });
  if (!removal) throw notFound('Removal request not found.');
  return removalDto(ctx, user, removal);
}

export async function listRemovals(ctx, user) {
  const removals = await ctx.store
    .collection('removals')
    .findMany({ userId: user._id }, { sort: { updatedAt: -1 }, limit: 100 });
  const items = [];
  for (const removal of removals) items.push(await removalDto(ctx, user, removal));
  return { items };
}

export async function updateDraft(ctx, user, removalId, { text, version }) {
  const removal = await ctx.store.collection('removals').findOne({ _id: removalId, userId: user._id });
  if (!removal) throw notFound('Removal request not found.');
  if (removal.status !== 'draft') throw conflict('INVALID_TRANSITION', 'Only a draft can be edited.');
  if (Number(version) !== Number(removal.contentVersion)) {
    throw conflict('VERSION_CONFLICT', 'This draft changed elsewhere. Reload before editing.');
  }
  const content = requireString(text, { field: 'Draft text', min: 40, max: 4000 });
  const nextVersion = removal.contentVersion + 1;
  const now = ctx.clock().toISOString();
  await ctx.store.collection('removals').updateOne(
    { _id: removal._id, userId: user._id, contentVersion: removal.contentVersion },
    {
      $set: {
        safeDraft: content,
        contentVersion: nextVersion,
        contentHash: draftHash(content),
        approval: null,
        updatedAt: now,
      },
    },
  );
  await audit(ctx, {
    actorId: user._id,
    eventType: 'removal.draft_updated',
    targetKind: 'removal',
    targetId: removal._id,
  });
  return getRemoval(ctx, user, removalId);
}

export async function approveRemoval(ctx, user, removalId, { version, contentHash, password }) {
  const removal = await ctx.store.collection('removals').findOne({ _id: removalId, userId: user._id });
  if (!removal) throw notFound('Removal request not found.');
  if (removal.status !== 'draft') throw conflict('INVALID_TRANSITION', 'Only a draft can be approved.');
  if (Number(version) !== Number(removal.contentVersion) || contentHash !== removal.contentHash) {
    throw conflict('CONTENT_CHANGED', 'The draft changed. Review the current text before approving.');
  }
  if (!(await verifyPassword(password || '', user.passwordHash))) {
    throw badRequest('REAUTH_FAILED', 'Re-enter your account password to approve this submission.');
  }
  await grantConsent(ctx, user, {
    identityId: removal.identityId,
    purpose: 'removal_submission',
    providerScope: removal.channelKey,
    disclosureVersion: 'removal-approval-2026-12-08',
  });
  const now = ctx.clock().toISOString();
  await ctx.store.collection('removals').updateOne(
    { _id: removal._id, userId: user._id, status: 'draft', contentHash: removal.contentHash },
    {
      $set: {
        status: 'approved',
        approval: { approvedAt: now, approvedBy: user._id, version: removal.contentVersion, contentHash: removal.contentHash },
        updatedAt: now,
      },
    },
  );
  await event(ctx, removal, { fromStatus: 'draft', toStatus: 'approved', actorType: 'user', reasonCode: 'APPROVED' });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'removal.approved',
    targetKind: 'removal',
    targetId: removal._id,
  });
  return getRemoval(ctx, user, removalId);
}

export async function submitRemoval(ctx, user, removalId) {
  const removal = await ctx.store.collection('removals').findOne({ _id: removalId, userId: user._id });
  if (!removal) throw notFound('Removal request not found.');
  if (removal.status === 'queued' || removal.status === 'submitted' || removal.status === 'provider_reported_removed') {
    return getRemoval(ctx, user, removalId);
  }
  if (removal.status !== 'approved') {
    throw conflict('INVALID_TRANSITION', 'Approve the current draft before submitting.');
  }
  if (!removal.approval || removal.approval.contentHash !== removal.contentHash) {
    throw conflict('APPROVAL_STALE', 'The approval does not match the current draft. Review and approve again.');
  }
  const approvedAt = new Date(removal.approval.approvedAt).getTime();
  if (ctx.clock().getTime() - approvedAt > 15 * 60 * 1000) {
    throw conflict('APPROVAL_EXPIRED', 'This approval is more than 15 minutes old. Approve the draft again.');
  }
  if (!(await hasConsent(ctx, user._id, {
    identityId: removal.identityId,
    purpose: 'removal_submission',
    providerScope: removal.channelKey,
  }))) {
    throw forbidden('CONSENT_REQUIRED', 'Removal submission consent is missing or was revoked.');
  }
  await transition(ctx, removal, 'queued', { actorType: 'user', reasonCode: 'SUBMITTED_BY_USER' });
  await enqueue(ctx, {
    kind: 'removal_submit',
    userId: user._id,
    identityId: removal.identityId,
    targetId: removal._id,
    mode: removal.mode,
    occurrenceKey: `removal-submit:${removal._id}:${removal.contentVersion}`,
    runAt: new Date(ctx.clock().getTime()),
  });
  await audit(ctx, {
    actorId: user._id,
    eventType: 'removal.submitted',
    targetKind: 'removal',
    targetId: removal._id,
  });
  return getRemoval(ctx, user, removalId);
}

export async function cancelRemoval(ctx, user, removalId) {
  const removal = await ctx.store.collection('removals').findOne({ _id: removalId, userId: user._id });
  if (!removal) throw notFound('Removal request not found.');
  if (!['draft', 'approved', 'queued'].includes(removal.status)) {
    throw conflict('INVALID_TRANSITION', 'This request can no longer be cancelled.');
  }
  await transition(ctx, removal, 'cancelled', { actorType: 'user', reasonCode: 'USER_CANCELLED' });
  await ctx.store.collection('jobs').updateOne(
    { userId: user._id, kind: 'removal_submit', targetId: removal._id, status: 'queued' },
    { $set: { status: 'cancelled', completedAt: ctx.clock().toISOString() } },
  );
  return getRemoval(ctx, user, removalId);
}

export async function requestVerification(ctx, user, removalId) {
  const removal = await ctx.store.collection('removals').findOne({ _id: removalId, userId: user._id });
  if (!removal) throw notFound('Removal request not found.');
  if (removal.status !== 'provider_reported_removed') {
    throw conflict('INVALID_TRANSITION', 'Verification starts only after the source reports the record removed.');
  }
  await enqueue(ctx, {
    kind: 'removal_verify',
    userId: user._id,
    identityId: removal.identityId,
    targetId: removal._id,
    mode: removal.mode,
    occurrenceKey: `removal-verify:${removal._id}:${Date.now()}`,
    runAt: new Date(ctx.clock().getTime()),
  });
  return getRemoval(ctx, user, removalId);
}

export async function processRemovalSubmit(ctx, job) {
  const removal = await ctx.store.collection('removals').findOne({ _id: job.targetId, userId: job.userId });
  if (!removal || !['queued', 'submitted', 'acknowledged'].includes(removal.status)) return;
  const finding = await ctx.store.collection('findings').findOne({ _id: removal.findingId, userId: removal.userId });
  if (!finding) {
    await transition(ctx, removal, 'failed', { actorType: 'system', reasonCode: 'FINDING_MISSING' });
    return;
  }

  let current = removal;
  if (current.status === 'queued') {
    current = await transition(ctx, current, 'submitted', {
      actorType: 'system',
      reasonCode: 'DELIVERED_TO_DEMO_SOURCE',
    });
  }
  if (current.status === 'submitted') {
    current = await transition(ctx, current, 'acknowledged', {
      actorType: 'provider',
      reasonCode: 'DEMO_SOURCE_ACKNOWLEDGED',
    });
  }

  const record = await ctx.store.collection('demoSourceRecords').findOne({
    userId: removal.userId,
    demoIdentityId: finding.identityId,
    recordKey: finding.providerRecordKey,
  });
  if (!record) {
    await transition(ctx, current, 'failed', { actorType: 'system', reasonCode: 'SOURCE_RECORD_NOT_FOUND' });
    return;
  }

  const receipt = `demo-receipt-${crypto.randomUUID()}`;
  const now = ctx.clock().toISOString();
  if (record.state !== 'removed') {
    await ctx.store.collection('demoSourceRecords').updateOne(
      { _id: record._id, state: 'published' },
      { $set: { state: 'removed', deletedAt: now, removalReceipt: receipt } },
    );
  }
  await ctx.store.collection('removals').updateOne(
    { _id: removal._id, userId: removal.userId },
    {
      $set: {
        providerReference: receipt,
        submittedAt: now,
        verificationStatus: 'pending',
        updatedAt: now,
      },
    },
  );
  await transition(ctx, current, 'provider_reported_removed', {
    actorType: 'provider',
    reasonCode: 'DEMO_SOURCE_REMOVED_RECORD',
  });
  await createNotification(ctx, {
    userId: removal.userId,
    eventKey: `removal:${removal._id}:removed`,
    type: 'removal_update',
    title: 'Demo source reported a removal',
    message: 'The synthetic record was unpublished. Run verification to confirm it is absent from the source.',
    targetId: removal._id,
  });
  await audit(ctx, {
    actorId: removal.userId,
    eventType: 'removal.provider_reported_removed',
    targetKind: 'removal',
    targetId: removal._id,
  });
}

export async function processRemovalVerify(ctx, job) {
  const removal = await ctx.store.collection('removals').findOne({ _id: job.targetId, userId: job.userId });
  if (!removal || removal.status !== 'provider_reported_removed') return;
  const finding = await ctx.store.collection('findings').findOne({ _id: removal.findingId, userId: removal.userId });
  if (!finding) return;
  const record = await ctx.store.collection('demoSourceRecords').findOne({
    userId: removal.userId,
    demoIdentityId: finding.identityId,
    recordKey: finding.providerRecordKey,
  });
  const now = ctx.clock().toISOString();
  const absent = !record || record.state !== 'published';
  const evidence = {
    _id: crypto.randomUUID(),
    userId: removal.userId,
    requestId: removal._id,
    evidenceType: 'authorised-source-recheck',
    method: 'Direct lookup in the app-owned synthetic source',
    result: absent ? 'absent' : 'still-present',
    scope: `record ${finding.providerRecordKey}`,
    safeReference: removal.providerReference || null,
    checkedAt: now,
  };
  await ctx.store.collection('verificationEvidence').insertOne(evidence);

  if (absent) {
    await ctx.store.collection('removals').updateOne(
      { _id: removal._id, userId: removal.userId },
      { $set: { verificationStatus: 'verified', updatedAt: now } },
    );
    await transition(ctx, removal, 'verified_removed', {
      actorType: 'system',
      reasonCode: 'SOURCE_RECHECK_ABSENT',
      evidenceId: evidence._id,
    });
    await createNotification(ctx, {
      userId: removal.userId,
      eventKey: `removal:${removal._id}:verified`,
      type: 'removal_verified',
      title: 'Removal verified in the demo source',
      message: 'The synthetic record is absent from the app-owned source. This does not imply deletion anywhere else.',
      targetId: removal._id,
    });
  } else {
    await ctx.store.collection('removals').updateOne(
      { _id: removal._id, userId: removal.userId },
      { $set: { verificationStatus: 'still-present', updatedAt: now } },
    );
    await transition(ctx, removal, 'failed', {
      actorType: 'system',
      reasonCode: 'SOURCE_RECHECK_STILL_PRESENT',
      evidenceId: evidence._id,
    });
  }
  await audit(ctx, {
    actorId: removal.userId,
    eventType: 'removal.verification_checked',
    targetKind: 'removal',
    targetId: removal._id,
    outcome: absent ? 'verified' : 'failed',
  });
}
