import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { AppError, badRequest, forbidden, notFound, requireEnum, requireString, unauthorized } from './errors.js';
import { safeEqual } from './security.js';
import { aiGuidance, ruleGuidance } from './guidance.js';
import { enqueue } from './jobs.js';
import {
  accountDto,
  changePassword,
  clearSessionCookie,
  findSession,
  login,
  logout,
  parseCookies,
  register,
  requestRecovery,
  resetPassword,
  revokeAllSessions,
  sendAccountCode,
  setSessionCookie,
  verifyAccountCode,
} from './services/auth.js';
import { exportAccount, deleteAccount, updateSettings } from './services/account.js';
import { grantConsent, listConsents, revokeConsent, hasConsent } from './services/consent.js';
import {
  createDemoIdentity,
  createIdentity,
  deleteIdentity,
  listIdentities,
  resetDemoSource,
  sendIdentityCode,
  simulateExposure,
  verifyIdentityCode,
} from './services/identities.js';
import { listMonitoring, setMonitoring, checkNow } from './services/monitoring.js';
import { listNotifications, markAllRead, markNotificationRead } from './services/notifications.js';
import {
  approveRemoval,
  cancelRemoval,
  createRemoval,
  getRemoval,
  listRemovals,
  requestVerification,
  submitRemoval,
  updateDraft,
} from './services/removals.js';
import {
  cancelScan,
  createScan,
  dashboard,
  findingDto,
  getFinding,
  getScan,
  listFindings,
  listProviders,
  listScans,
  markFindingAction,
} from './services/scans.js';
import { audit } from './services/audit.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idParam(req, name = 'id') {
  const value = String(req.params[name] || '');
  if (!UUID.test(value)) throw notFound('Resource not found.');
  return value;
}

function attachSession(ctx) {
  return async (req, _res, next) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[ctx.config.cookieName];
      const found = await findSession(ctx, token);
      if (found) {
        const user = await ctx.store.collection('users').findOne({ _id: found.session.userId });
        if (user && user.status === 'active') {
          req.session = found.session;
          req.user = user;
          req.csrfToken = found.csrfToken;
          const now = ctx.clock();
          const lastSeen = new Date(found.session.lastSeenAt || found.session.createdAt);
          if (now.getTime() - lastSeen.getTime() > 5 * 60 * 1000) {
            await ctx.store.collection('sessions').updateOne(
              { _id: found.session._id },
              { $set: { lastSeenAt: now.toISOString() } },
            );
          }
        }
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(unauthorized());
  next();
}

function mutationGuard(ctx) {
  return (req, _res, next) => {
    if (!MUTATING.has(req.method)) return next();
    if (req.get('x-privacyguard') !== '1') {
      return next(
        new AppError(403, 'CSRF_HEADER_MISSING', 'Missing the required PrivacyGuard request header. Reload and try again.'),
      );
    }
    const origin = req.get('origin');
    if (origin) {
      const normalized = origin.replace(/\/+$/, '');
      if (!ctx.config.allowedOrigins.has(normalized)) {
        return next(new AppError(403, 'ORIGIN_REJECTED', 'This request did not come from an allowed application origin.'));
      }
    }
    if (req.user) {
      const token = req.get('x-privacyguard-token') || '';
      if (!safeEqual(token, req.csrfToken || '')) {
        return next(new AppError(403, 'CSRF_TOKEN_INVALID', 'Your security token is out of date. Reload and try again.'));
      }
    }
    next();
  };
}

async function guidanceFor(ctx, user, { question = '', findingId = null }) {
  let finding = null;
  if (findingId) {
    const raw = await ctx.store.collection('findings').findOne({ _id: findingId, userId: user._id });
    if (!raw) throw notFound('Finding not found.');
    finding = findingDto(ctx, raw);
  }
  if (ctx.config.ai.configured) {
    const consented = await hasConsent(ctx, user._id, {
      identityId: null,
      purpose: 'external_ai',
      providerScope: 'openai',
    });
    if (consented) {
      const result = await aiGuidance(ctx, { user, finding, question });
      if (result.ok) return result.guidance;
      return { ...ruleGuidance({ question, finding }), reason: result.reason };
    }
    return { ...ruleGuidance({ question, finding }), reason: 'AI_CONSENT_REQUIRED' };
  }
  return ruleGuidance({ question, finding });
}

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy ? 1 : false);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: ctx.config.isProduction ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );

  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    if (ctx.config.logRequests) {
      const started = process.hrtime.bigint();
      res.on('finish', () => {
        // Path only: query strings can contain user search terms.
        ctx.logger.info(JSON.stringify({
          requestId: req.requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
          ...(req.user ? { userId: req.user._id } : {}),
        }));
      });
    }
    next();
  });

  const globalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.', requestId: req.requestId },
      }),
  });
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a few minutes and try again.', requestId: req.requestId },
      }),
  });
  const otpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many code requests. Wait a few minutes and try again.', requestId: req.requestId },
      }),
  });

  app.use('/api', globalLimiter);
  app.use(express.json({ limit: '24kb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    next();
  });
  app.use('/api', attachSession(ctx));
  app.use('/api', mutationGuard(ctx));

  const api = express.Router();
  const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  api.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      mode: ctx.config.breach.configured && ctx.config.breach.liveEnabled ? 'live-capable' : 'demo',
      database: ctx.store.kind,
      version: ctx.config.releaseVersion,
    });
  });

  api.get('/ready', wrap(async (_req, res) => {
    try {
      await ctx.store.ping();
      res.json({ ready: true, store: ctx.store.kind, version: ctx.config.releaseVersion });
    } catch (error) {
      res.status(503).json({ ready: false, store: ctx.store.kind, message: 'Store unavailable.' });
    }
  }));

  // ---- Authentication ---------------------------------------------------
  api.post('/auth/register', authLimiter, wrap(async (req, res) => {
    const { email, password } = req.body || {};
    const { user, session } = await register(ctx, {
      email,
      password,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    setSessionCookie(res, ctx.config, session.token);
    res.status(201).json({
      user: accountDto(ctx, user),
      csrfToken: session.csrfToken,
      sessionExpiresAt: session.expiresAt,
    });
  }));

  api.post('/auth/login', authLimiter, wrap(async (req, res) => {
    const { email, password } = req.body || {};
    const { user, session } = await login(ctx, {
      email,
      password,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    setSessionCookie(res, ctx.config, session.token);
    res.json({
      user: accountDto(ctx, user),
      csrfToken: session.csrfToken,
      sessionExpiresAt: session.expiresAt,
    });
  }));

  api.post('/auth/logout', wrap(async (req, res) => {
    if (req.session) await logout(ctx, req.session);
    clearSessionCookie(res, ctx.config);
    res.status(204).end();
  }));

  api.get('/auth/me', requireAuth, wrap(async (req, res) => {
    res.json({ user: accountDto(ctx, req.user), csrfToken: req.csrfToken });
  }));

  api.post('/auth/send-code', requireAuth, otpLimiter, wrap(async (req, res) => {
    res.json(await sendAccountCode(ctx, req.user));
  }));

  api.post('/auth/verify-email', requireAuth, otpLimiter, wrap(async (req, res) => {
    const result = await verifyAccountCode(ctx, req.user, req.body?.code);
    const user = await ctx.store.collection('users').findOne({ _id: req.user._id });
    res.json({ ...result, user: accountDto(ctx, user) });
  }));

  api.post('/auth/forgot-password', authLimiter, wrap(async (req, res) => {
    res.json(await requestRecovery(ctx, req.body?.email));
  }));

  api.post('/auth/reset-password', authLimiter, wrap(async (req, res) => {
    res.json(await resetPassword(ctx, { token: req.body?.token, password: req.body?.password }));
  }));

  api.post('/auth/change-password', requireAuth, wrap(async (req, res) => {
    res.json(await changePassword(ctx, req.user, {
      currentPassword: req.body?.currentPassword,
      newPassword: req.body?.newPassword,
      exceptSessionId: req.session._id,
    }));
  }));

  api.post('/auth/revoke-sessions', requireAuth, wrap(async (req, res) => {
    const revoked = await revokeAllSessions(ctx, req.user._id, req.session._id);
    res.json({ revoked });
  }));

  // ---- Identities -------------------------------------------------------
  api.get('/identities', requireAuth, wrap(async (req, res) => {
    res.json({ items: await listIdentities(ctx, req.user._id) });
  }));

  api.post('/identities', requireAuth, wrap(async (req, res) => {
    const { type, value } = req.body || {};
    const result = await createIdentity(ctx, req.user, { type, value });
    res.status(201).json(result);
  }));

  api.post('/identities/demo', requireAuth, wrap(async (req, res) => {
    const identity = await createDemoIdentity(ctx, req.user, { type: req.body?.type || 'email' });
    res.status(201).json({ identity });
  }));

  api.post('/identities/:id/send-code', requireAuth, otpLimiter, wrap(async (req, res) => {
    res.json(await sendIdentityCode(ctx, req.user, idParam(req)));
  }));

  api.post('/identities/:id/verify', requireAuth, otpLimiter, wrap(async (req, res) => {
    res.json({ identity: await verifyIdentityCode(ctx, req.user, idParam(req), req.body?.code) });
  }));

  api.delete('/identities/:id', requireAuth, wrap(async (req, res) => {
    res.json(await deleteIdentity(ctx, req.user, idParam(req)));
  }));

  api.post('/identities/:id/simulate-exposure', requireAuth, wrap(async (req, res) => {
    res.status(201).json(await simulateExposure(ctx, req.user, { identityId: idParam(req) }));
  }));

  // ---- Consent ----------------------------------------------------------
  api.get('/consents', requireAuth, wrap(async (req, res) => {
    res.json({ items: await listConsents(ctx, req.user._id) });
  }));

  api.post('/consents', requireAuth, wrap(async (req, res) => {
    const body = req.body || {};
    const identityId = body.identityId ? idParam({ params: { id: body.identityId } }) : null;
    const consent = await grantConsent(ctx, req.user, {
      identityId,
      purpose: body.purpose,
      providerScope: body.providerScope || 'all',
      disclosureVersion: body.disclosureVersion || 'ui-2026-12-08',
    });
    res.status(201).json({ consent });
  }));

  api.delete('/consents/:id', requireAuth, wrap(async (req, res) => {
    res.json({ consent: await revokeConsent(ctx, req.user, idParam(req)) });
  }));

  // ---- Providers, scans and findings -----------------------------------
  api.get('/providers', requireAuth, wrap(async (_req, res) => {
    res.json({ items: await listProviders(ctx) });
  }));

  api.get('/dashboard', requireAuth, wrap(async (req, res) => {
    res.json(await dashboard(ctx, req.user));
  }));

  api.post('/scans', requireAuth, wrap(async (req, res) => {
    const body = req.body || {};
    if (!body.identityId) throw badRequest('INVALID_INPUT', 'Choose an identity to scan.');
    const identityId = idParam({ params: { id: body.identityId } });
    const providerIds = body.providerIds === undefined ? [] : body.providerIds;
    if (!Array.isArray(providerIds) || providerIds.some((id) => typeof id !== 'string' || id.length > 40)) {
      throw badRequest('INVALID_INPUT', 'providerIds must be an array of provider identifiers.');
    }
    const idempotencyKey = (req.get('idempotency-key') || '').slice(0, 80) || null;
    const { scan, reused } = await createScan(ctx, req.user, { identityId, providerIds, idempotencyKey });
    res.status(reused ? 200 : 202).json({ scan });
  }));

  api.get('/scans', requireAuth, wrap(async (req, res) => {
    res.json({ items: await listScans(ctx, req.user, { limit: Number(req.query.limit) || 10 }) });
  }));

  api.get('/scans/:id', requireAuth, wrap(async (req, res) => {
    res.json({ scan: await getScan(ctx, req.user, idParam(req)) });
  }));

  api.post('/scans/:id/cancel', requireAuth, wrap(async (req, res) => {
    res.json(await cancelScan(ctx, req.user, idParam(req)));
  }));

  api.get('/findings', requireAuth, wrap(async (req, res) => {
    res.json(
      await listFindings(ctx, req.user, {
        severity: req.query.severity,
        identityId: req.query.identityId,
        mode: req.query.mode,
        status: req.query.status,
        search: req.query.search,
      }),
    );
  }));

  api.get('/findings/:id', requireAuth, wrap(async (req, res) => {
    res.json({ finding: await getFinding(ctx, req.user, idParam(req)) });
  }));

  api.post('/findings/:id/explain', requireAuth, wrap(async (req, res) => {
    const findingId = idParam(req);
    const question = req.body?.question ? requireString(req.body.question, { field: 'Question', max: 500 }) : '';
    res.json({ guidance: await guidanceFor(ctx, req.user, { question, findingId }) });
  }));

  api.patch('/findings/:id/actions/:actionId', requireAuth, wrap(async (req, res) => {
    const actionId = String(req.params.actionId || '');
    if (!/^[A-Z_]{3,40}$/.test(actionId)) throw badRequest('INVALID_ACTION', 'Unknown action identifier.');
    const finding = await markFindingAction(ctx, req.user, idParam(req), actionId, req.body?.done);
    res.json({ finding });
  }));

  api.post('/guidance', requireAuth, wrap(async (req, res) => {
    const question = requireString(req.body?.question, { field: 'Question', max: 500 });
    const findingId = req.body?.findingId ? idParam({ params: { id: req.body.findingId } }) : null;
    res.json({ guidance: await guidanceFor(ctx, req.user, { question, findingId }) });
  }));

  // ---- Removal requests -------------------------------------------------
  api.get('/removals', requireAuth, wrap(async (req, res) => {
    res.json(await listRemovals(ctx, req.user));
  }));

  api.post('/removals', requireAuth, wrap(async (req, res) => {
    if (!req.body?.findingId) throw badRequest('INVALID_INPUT', 'Choose a finding.');
    const { removal, reused } = await createRemoval(ctx, req.user, {
      findingId: idParam({ params: { id: req.body.findingId } }),
    });
    res.status(reused ? 200 : 201).json({ removal });
  }));

  api.get('/removals/:id', requireAuth, wrap(async (req, res) => {
    res.json({ removal: await getRemoval(ctx, req.user, idParam(req)) });
  }));

  api.patch('/removals/:id/draft', requireAuth, wrap(async (req, res) => {
    res.json({
      removal: await updateDraft(ctx, req.user, idParam(req), {
        text: req.body?.text,
        version: req.body?.version,
      }),
    });
  }));

  api.post('/removals/:id/approve', requireAuth, wrap(async (req, res) => {
    res.json({
      removal: await approveRemoval(ctx, req.user, idParam(req), {
        version: req.body?.version,
        contentHash: req.body?.contentHash,
        password: req.body?.password,
      }),
    });
  }));

  api.post('/removals/:id/submit', requireAuth, wrap(async (req, res) => {
    res.json({ removal: await submitRemoval(ctx, req.user, idParam(req)) });
  }));

  api.post('/removals/:id/verify', requireAuth, wrap(async (req, res) => {
    res.json({ removal: await requestVerification(ctx, req.user, idParam(req)) });
  }));

  api.post('/removals/:id/cancel', requireAuth, wrap(async (req, res) => {
    res.json({ removal: await cancelRemoval(ctx, req.user, idParam(req)) });
  }));

  // ---- Monitoring and notifications ------------------------------------
  api.get('/monitoring', requireAuth, wrap(async (req, res) => {
    res.json(await listMonitoring(ctx, req.user));
  }));

  api.put('/monitoring/:id', requireAuth, wrap(async (req, res) => {
    res.json(
      await setMonitoring(ctx, req.user, idParam(req), {
        enabled: req.body?.enabled,
        intervalHours: req.body?.intervalHours,
      }),
    );
  }));

  api.post('/monitoring/:id/check', requireAuth, wrap(async (req, res) => {
    res.status(202).json({ scan: await checkNow(ctx, req.user, idParam(req)) });
  }));

  api.get('/notifications', requireAuth, wrap(async (req, res) => {
    res.json(await listNotifications(ctx, req.user._id, { limit: Number(req.query.limit) || 30 }));
  }));

  api.patch('/notifications/:id/read', requireAuth, wrap(async (req, res) => {
    res.json(await markNotificationRead(ctx, req.user._id, idParam(req)));
  }));

  api.post('/notifications/read-all', requireAuth, wrap(async (req, res) => {
    res.json(await markAllRead(ctx, req.user._id));
  }));

  // ---- Settings and privacy --------------------------------------------
  api.patch('/settings', requireAuth, wrap(async (req, res) => {
    res.json({ user: await updateSettings(ctx, req.user, req.body || {}) });
  }));

  api.get('/privacy/export', requireAuth, wrap(async (req, res) => {
    const payload = await exportAccount(ctx, req.user);
    res.setHeader('Content-Disposition', `attachment; filename="privacyguard-export-${Date.now()}.json"`);
    res.json(payload);
  }));

  api.post('/privacy/account-delete', requireAuth, wrap(async (req, res) => {
    const result = await deleteAccount(ctx, req.user, {
      password: req.body?.password,
      confirmation: req.body?.confirmation,
    });
    clearSessionCookie(res, ctx.config);
    res.json(result);
  }));

  api.post('/demo/reset', requireAuth, wrap(async (req, res) => {
    if (req.body?.confirm !== true) throw badRequest('CONFIRMATION_REQUIRED', 'Send confirm: true to reset synthetic demo data.');
    res.json(await resetDemoSource(ctx, req.user));
  }));

  // ---- Legacy Phase 2/3 compatibility ----------------------------------
  api.post('/scan', requireAuth, wrap(async (req, res) => {
    const identities = await listIdentities(ctx, req.user._id);
    const demo = identities.find((identity) => identity.mode === 'demo');
    if (!demo) {
      throw badRequest('DEMO_IDENTITY_REQUIRED', 'Create a demo identity in Identities before using the legacy demo scan.');
    }
    await grantConsent(ctx, req.user, {
      identityId: demo.id,
      purpose: 'manual_scan',
      providerScope: 'demo-source',
      disclosureVersion: 'legacy-demo',
    });
    const { scan } = await createScan(ctx, req.user, { identityId: demo.id });
    const findings = await listFindings(ctx, req.user, {});
    res.json({ mode: 'demo', scan, findings: findings.items });
  }));

  api.delete('/workspace', requireAuth, wrap(async (req, res) => {
    res.json(await resetDemoSource(ctx, req.user));
  }));

  api.use((req, res) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'API route not found.', requestId: req.requestId },
    });
  });

  app.use('/api', api);

  if (ctx.config.isProduction) {
    const dist = path.join(ctx.config.root, 'dist');
    // Vite emits content-hashed files under /assets; cache those aggressively.
    app.use(
      '/assets',
      express.static(path.join(dist, 'assets'), {
        index: false,
        maxAge: '1y',
        immutable: true,
        fallthrough: true,
      }),
    );
    app.use(
      express.static(dist, {
        index: false,
        maxAge: 0,
        setHeaders(res, file) {
          if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      // A missing hashed asset is a real 404, not the SPA shell.
      if (path.extname(req.path)) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(dist, 'index.html'), (error) => {
        if (error) next(error);
      });
    });
  }

  app.use((error, req, res, _next) => {
    let status = Number(error.status) || 500;
    let code = error.code || 'INTERNAL_ERROR';
    let message = error.message || 'Something went wrong.';
    if (error.type === 'entity.too.large') {
      status = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'The request is too large.';
    } else if (error instanceof SyntaxError && 'body' in error) {
      status = 400;
      code = 'INVALID_JSON';
      message = 'The request body is not valid JSON.';
    }
    if (!(error instanceof AppError) && status >= 500) {
      ctx.logger.error(`[${req.requestId}] ${code}: ${error.message}`);
      message = 'The request could not be completed. Try again.';
    }
    if (res.headersSent) return;
    res.status(status).json({
      error: {
        code,
        message,
        requestId: req.requestId,
        ...(error.extra || {}),
      },
    });
  });

  return app;
}
