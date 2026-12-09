import crypto from 'node:crypto';

export async function audit(ctx, { actorId, eventType, targetKind, targetId, outcome = 'success', requestId }) {
  try {
    await ctx.store.collection('auditEvents').insertOne({
      _id: crypto.randomUUID(),
      actorId: actorId || null,
      eventType,
      targetKind: targetKind || null,
      targetId: targetId || null,
      outcome,
      correlationId: requestId || null,
      // Stored as a Date so the Mongo TTL index enforces retention.
      createdAt: ctx.clock ? ctx.clock() : new Date(),
    });
  } catch (error) {
    ctx.logger.warn(`Audit write failed for ${eventType}: ${error.message}`);
  }
}
