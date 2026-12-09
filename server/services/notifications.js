import crypto from 'node:crypto';
import { notFound } from '../errors.js';
import { accountEmail } from './auth.js';

export async function createNotification(ctx, { userId, eventKey, type, title, message, targetId = null }) {
  const existing = await ctx.store.collection('notifications').findOne({ userId, eventKey });
  if (existing) return existing;
  const notification = {
    _id: crypto.randomUUID(),
    userId,
    eventKey,
    type,
    title: String(title).slice(0, 120),
    message: String(message).slice(0, 300),
    targetId,
    createdAt: ctx.clock().toISOString(),
    readAt: null,
    channelStatus: 'in-app',
  };
  try {
    await ctx.store.collection('notifications').insertOne(notification);
  } catch (error) {
    if (error.code === 11000) return ctx.store.collection('notifications').findOne({ userId, eventKey });
    throw error;
  }

  // Optional email delivery: only when SMTP, a verified account email and an
  // explicit user preference are all present. Message content is non-sensitive.
  if (ctx.config.notifications.enabled && ctx.config.smtp.configured) {
    try {
      const user = await ctx.store.collection('users').findOne({ _id: userId });
      if (user?.settings?.emailNotifications && user.emailVerified) {
        await ctx.mailer.send({
          to: accountEmail(ctx, user),
          subject: 'PrivacyGuard: a new update needs your attention',
          text: `${notification.title}. ${notification.message}\n\nSign in to review it: ${ctx.config.origin}/#/notifications`,
        });
        await ctx.store.collection('notifications').updateOne(
          { _id: notification._id, userId },
          { $set: { channelStatus: 'emailed' } },
        );
      }
    } catch {
      await ctx.store.collection('notifications').updateOne(
        { _id: notification._id, userId },
        { $set: { channelStatus: 'email-failed' } },
      );
    }
  }
  return notification;
}

export async function listNotifications(ctx, userId, { limit = 30 } = {}) {
  const items = await ctx.store
    .collection('notifications')
    .findMany({ userId }, { sort: { createdAt: -1 }, limit: Math.min(50, limit) });
  const unread = await ctx.store.collection('notifications').countDocuments({ userId, readAt: null });
  return {
    items: items.map((item) => ({
      id: item._id,
      type: item.type,
      title: item.title,
      message: item.message,
      targetId: item.targetId,
      createdAt: item.createdAt,
      readAt: item.readAt,
    })),
    unread,
  };
}

export async function markNotificationRead(ctx, userId, notificationId) {
  const notification = await ctx.store.collection('notifications').findOne({ _id: notificationId, userId });
  if (!notification) throw notFound('Notification not found.');
  if (!notification.readAt) {
    await ctx.store.collection('notifications').updateOne(
      { _id: notification._id, userId },
      { $set: { readAt: ctx.clock().toISOString() } },
    );
  }
  return { read: true };
}

export async function markAllRead(ctx, userId) {
  const unread = await ctx.store.collection('notifications').findMany({ userId, readAt: null });
  const now = ctx.clock().toISOString();
  for (const notification of unread) {
    await ctx.store.collection('notifications').updateOne(
      { _id: notification._id, userId },
      { $set: { readAt: now } },
    );
  }
  return { updated: unread.length };
}
