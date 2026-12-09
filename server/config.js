import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

function integer(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function decodeKey(value, field, warnings, { required = false } = {}) {
  if (!value) {
    if (required) throw new Error(`${field} is required.`);
    return null;
  }
  let buffer;
  try {
    buffer = Buffer.from(value, 'base64');
  } catch {
    buffer = null;
  }
  if (!buffer || buffer.length !== 32) {
    throw new Error(
      `${field} must be a base64-encoded 32-byte secret. Generate one with: ` +
        `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`,
    );
  }
  return buffer;
}

function developmentKeys(dataDir, warnings) {
  const file = path.join(dataDir, 'dev-keys.json');
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`Development key file ${file} is unreadable. Delete it to regenerate (demo data will reset).`);
    }
  }
  const keys = {
    identityEncryptionKey: crypto.randomBytes(32).toString('base64'),
    identityHmacKey: crypto.randomBytes(32).toString('base64'),
    otpSecret: crypto.randomBytes(32).toString('base64'),
    csrfSecret: crypto.randomBytes(32).toString('base64'),
    createdAt: new Date().toISOString(),
    note: 'Development-only keys. Never copy these into staging or production.',
  };
  fs.writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 });
  warnings.push('Generated development encryption keys in data/dev-keys.json (development only).');
  return keys;
}

export function loadConfig(options = {}) {
  const envFile = options.envFile || path.join(ROOT, '.env');
  const fileEnv = options.env ? {} : readEnvFile(envFile);
  const env = options.env ? { ...options.env } : { ...fileEnv, ...process.env };

  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const dataDir = path.resolve(options.dataDir || env.DATA_DIR || path.join(ROOT, 'data'));
  fs.mkdirSync(dataDir, { recursive: true });

  const warnings = [];
  const cookieSecure = bool(env.COOKIE_SECURE, isProduction);
  const origin = (env.APP_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');

  let generated = {};
  if (!isProduction) {
    const missing = ['IDENTITY_ENCRYPTION_KEY', 'IDENTITY_HMAC_KEY', 'OTP_SECRET', 'CSRF_SECRET'].some(
      (key) => !env[key],
    );
    if (missing) generated = developmentKeys(dataDir, warnings);
  }

  const keyValue = (name, field) => env[name] || generated[field] || '';

  const keys = {
    encryptionKey: decodeKey(keyValue('IDENTITY_ENCRYPTION_KEY', 'identityEncryptionKey'), 'IDENTITY_ENCRYPTION_KEY', warnings, {
      required: isProduction,
    }),
    hmacKey: decodeKey(keyValue('IDENTITY_HMAC_KEY', 'identityHmacKey'), 'IDENTITY_HMAC_KEY', warnings, {
      required: isProduction,
    }),
    otpSecret: keyValue('OTP_SECRET', 'otpSecret'),
    csrfSecret: keyValue('CSRF_SECRET', 'csrfSecret'),
    keyVersion: integer(env.KEY_VERSION, 1, { min: 1, max: 99 }),
  };

  if (!isProduction && (!keys.otpSecret || !keys.csrfSecret)) {
    throw new Error('OTP_SECRET and CSRF_SECRET are required in production.');
  }

  const smtpConfigured = Boolean(env.SMTP_HOST && env.SMTP_FROM);
  const aiProvider = (env.AI_PROVIDER || 'rules').toLowerCase();
  const breachProvider = (env.BREACH_PROVIDER || 'mock').toLowerCase();
  const aiConfigured = aiProvider === 'openai' && Boolean(env.OPENAI_API_KEY && env.OPENAI_MODEL);
  const hibpConfigured = breachProvider === 'hibp' && Boolean(env.HIBP_API_KEY);
  const liveScanEnabled = bool(env.LIVE_SCAN_ENABLED, false);
  const monitoringEnabled = bool(env.MONITORING_ENABLED, true);
  const inlineWorker = bool(env.INLINE_WORKER, !isProduction);

  const config = {
    root: ROOT,
    dataDir,
    nodeEnv,
    isProduction,
    appEnv: env.APP_ENV || 'local',
    origin,
    allowedOrigins: new Set(
      [
        origin,
        ...(isProduction ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173']),
      ].filter(Boolean),
    ),
    host: env.HOST || '127.0.0.1',
    // PORT=0 (an ephemeral port) is not useful for the local Vite proxy, so treat it as unset.
    port: integer(env.PORT, 3001, { min: 0, max: 65535 }) || 3001,
    trustProxy: bool(env.TRUST_PROXY, false),
    mongoUri: env.MONGODB_URI || 'mongodb://127.0.0.1:27017',
    dbName: env.MONGODB_DB || 'privacyguard',
    storeDriver: (env.STORE_DRIVER || '').toLowerCase(),
    mongo: {
      maxPoolSize: integer(env.MONGODB_MAX_POOL_SIZE, 20, { min: 1, max: 200 }),
      serverSelectionTimeoutMs: integer(env.MONGODB_SERVER_SELECTION_TIMEOUT_MS, isProduction ? 10000 : 1500, {
        min: 500,
        max: 60000,
      }),
      connectTimeoutMs: integer(env.MONGODB_CONNECT_TIMEOUT_MS, isProduction ? 10000 : 1500, {
        min: 500,
        max: 60000,
      }),
      retryWrites: bool(env.MONGODB_RETRY_WRITES, true),
    },
    shutdownTimeoutMs: integer(env.SHUTDOWN_TIMEOUT_MS, 12000, { min: 1000, max: 60000 }),
    logRequests: bool(env.LOG_REQUESTS, isProduction),
    retention: {
      jobDays: integer(env.JOB_RETENTION_DAYS, 30, { min: 1, max: 3650 }),
      notificationDays: integer(env.NOTIFICATION_RETENTION_DAYS, 180, { min: 1, max: 3650 }),
      // Audit retention is fixed at 90 days by the TTL index in db.js.
      auditDays: 90,
      pruneIntervalHours: integer(env.PRUNE_INTERVAL_HOURS, 24, { min: 1, max: 168 }),
    },
    cookieSecure,
    cookieName: 'pg_session',
    sessionTtlHours: integer(env.SESSION_TTL_HOURS, 168, { min: 1, max: 720 }),
    sessionIdleMinutes: integer(env.SESSION_IDLE_MINUTES, 60 * 24 * 3, { min: 5, max: 60 * 24 * 30 }),
    keys,
    smtp: {
      configured: smtpConfigured,
      host: env.SMTP_HOST || '',
      port: integer(env.SMTP_PORT, 587, { min: 1, max: 65535 }),
      secure: bool(env.SMTP_SECURE, false),
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
      from: env.SMTP_FROM || 'PrivacyGuard <no-reply@privacyguard.local>',
    },
    ai: {
      provider: aiProvider,
      configured: aiConfigured,
      apiKey: env.OPENAI_API_KEY || '',
      model: env.OPENAI_MODEL || '',
      timeoutMs: integer(env.AI_TIMEOUT_MS, 15000, { min: 1000, max: 60000 }),
      dailyLimit: integer(env.AI_MAX_REQUESTS_PER_USER_DAY, 20, { min: 1, max: 500 }),
      baseUrl: 'https://api.openai.com/v1',
    },
    breach: {
      provider: breachProvider,
      configured: hibpConfigured,
      liveEnabled: liveScanEnabled,
      apiKey: env.HIBP_API_KEY || '',
      userAgent: env.HIBP_USER_AGENT || 'PrivacyGuard',
    },
    removal: {
      provider: (env.REMOVAL_PROVIDER || 'mock').toLowerCase(),
      liveEnabled: bool(env.LIVE_REMOVAL_ENABLED, false),
    },
    phone: {
      provider: (env.PHONE_VERIFICATION_PROVIDER || 'disabled').toLowerCase(),
      configured: false,
    },
    monitoring: {
      enabled: monitoringEnabled,
      defaultIntervalHours: integer(env.MONITOR_INTERVAL_HOURS, 24, { min: 1, max: 168 }),
      pollMs: integer(env.WORKER_POLL_MS, 1500, { min: 250, max: 60000 }),
      leaseSeconds: integer(env.JOB_LEASE_SECONDS, 120, { min: 10, max: 3600 }),
      inlineWorker,
    },
    notifications: {
      enabled: bool(env.NOTIFICATIONS_ENABLED, true),
      email: bool(env.EMAIL_NOTIFICATIONS_ENABLED, false) && smtpConfigured,
    },
    logLevel: (env.LOG_LEVEL || 'info').toLowerCase(),
    policyVersion: '2026-12-08.1',
    consentPolicyVersion: '2026-12-08.1',
    releaseVersion: '0.7.0',
    warnings,
  };

  if (!smtpConfigured) {
    warnings.push('SMTP is not configured. Email verification and reset links are written to data/dev-mail.log in development.');
  }
  if (!aiConfigured) {
    warnings.push('External AI is not configured. Guidance uses the deterministic rules engine.');
  }
  if (!hibpConfigured || !liveScanEnabled) {
    warnings.push('Live breach lookup is disabled. Scanning uses the synthetic demo source only.');
  }
  if (!isProduction && monitoringEnabled) {
    warnings.push('Monitoring schedules are active, but delivery depends on this worker process running.');
  }
  if (isProduction && inlineWorker) {
    warnings.push('INLINE_WORKER is enabled in production. Prefer a separate worker process so API restarts do not interrupt jobs.');
  }

  if (isProduction) {
    const problems = [];
    if (!cookieSecure) problems.push('COOKIE_SECURE must be true');
    if (!/^https:\/\//.test(origin)) problems.push('APP_ORIGIN must be an https origin');
    if (!keys.encryptionKey || !keys.hmacKey) problems.push('identity keys are missing');
    if (!keys.otpSecret || !keys.csrfSecret) problems.push('OTP_SECRET and CSRF_SECRET are required');
    if (!smtpConfigured) problems.push('SMTP_HOST and SMTP_FROM are required in production');
    if (config.mongoUri.includes('127.0.0.1') || config.mongoUri.includes('localhost')) {
      problems.push('MONGODB_URI must not point at localhost');
    }
    if (config.storeDriver === 'file') problems.push('STORE_DRIVER=file is not supported in production');
    if (problems.length) {
      throw new Error(`Refusing to start in production: ${problems.join('; ')}.`);
    }
  }

  return config;
}
