import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createContext } from '../context.js';
import { openStore } from '../db.js';

const key = () => crypto.randomBytes(32).toString('base64');

function productionEnv(overrides = {}) {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'test',
    APP_ORIGIN: 'https://app.example.com',
    COOKIE_SECURE: 'true',
    MONGODB_URI: 'mongodb://db.internal:27017',
    MONGODB_DB: 'privacyguard_prodtest',
    IDENTITY_ENCRYPTION_KEY: key(),
    IDENTITY_HMAC_KEY: key(),
    OTP_SECRET: key(),
    CSRF_SECRET: key(),
    SMTP_HOST: 'smtp.example.com',
    SMTP_FROM: 'PrivacyGuard <no-reply@example.com>',
    INLINE_WORKER: 'false',
    MONITORING_ENABLED: 'false',
    LOG_REQUESTS: 'false',
    ...overrides,
  };
}

test('production configuration fails closed', () => {
  assert.throws(
    () => loadConfig({ env: productionEnv({ MONGODB_URI: 'mongodb://127.0.0.1:27017' }) }),
    /must not point at localhost/,
  );
  assert.throws(
    () => loadConfig({ env: productionEnv({ APP_ORIGIN: 'http://app.example.com' }) }),
    /APP_ORIGIN must be an https origin/,
  );
  assert.throws(
    () => loadConfig({ env: productionEnv({ IDENTITY_ENCRYPTION_KEY: '' }) }),
    /IDENTITY_ENCRYPTION_KEY is required/,
  );
  assert.throws(
    () => loadConfig({ env: productionEnv({ STORE_DRIVER: 'file' }) }),
    /STORE_DRIVER=file is not supported in production/,
  );
  assert.throws(
    () => loadConfig({ env: productionEnv({ SMTP_HOST: '', SMTP_FROM: '' }) }),
    /SMTP_HOST and SMTP_FROM are required in production/,
  );
  const config = loadConfig({ env: productionEnv() });
  assert.equal(config.isProduction, true);
  assert.equal(config.cookieSecure, true);
});

test('production app serves the built shell, secure cookies and immutable assets', async (t) => {
  const dist = path.join(process.cwd(), 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    t.skip('Run npm run build first: dist/index.html is missing.');
    return;
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacyguard-prod-'));
  const config = loadConfig({ dataDir, env: productionEnv() });
  // Config gates already passed with a non-local URI; use the file store here so
  // the HTTP/production behavior can be tested without a live database.
  const store = await openStore({ ...config, storeDriver: 'file' });
  const ctx = await createContext({ config, store });
  const app = createApp(ctx);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type') || '', /text\/html/);
    assert.match(await root.text(), /<div id="root">/);
    assert.equal(root.headers.get('x-powered-by'), null);
    assert.equal(root.headers.get('cache-control'), 'no-store');
    assert.match(root.headers.get('content-security-policy') || '', /default-src 'self'/);

    const assetDir = path.join(dist, 'assets');
    const asset = fs.readdirSync(assetDir).find((name) => name.endsWith('.js'));
    assert.ok(asset, 'a hashed JavaScript asset exists');
    const assetResponse = await fetch(`${base}/assets/${asset}`);
    assert.equal(assetResponse.status, 200);
    assert.match(assetResponse.headers.get('cache-control') || '', /immutable/);
    assert.match(assetResponse.headers.get('cache-control') || '', /max-age=31536000/);

    const ready = await fetch(`${base}/api/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).ready, true);

    const register = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-privacyguard': '1' },
      body: JSON.stringify({ email: 'prod-check@example.com', password: 'CorrectHorseBattery9' }),
    });
    assert.equal(register.status, 201, await register.text());
    const cookie = register.headers.getSetCookie().find((entry) => entry.startsWith('pg_session='));
    assert.ok(cookie, 'session cookie is set');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\/api/);

    const spa = await fetch(`${base}/findings/anything`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /<div id="root">/);

    const missing = await fetch(`${base}/assets/does-not-exist.js`);
    assert.equal(missing.status, 404);
    assert.ok(!(await missing.text()).includes('<div id="root">'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
