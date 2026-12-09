import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EJSON } from 'bson';
import { loadConfig } from '../config.js';
import { ensureIndexes, openStore } from '../db.js';
import { restoreBackup, writeBackup } from '../data-ops.js';
import crypto from 'node:crypto';

const RUN = Boolean(process.env.TEST_MONGODB_URI) || process.env.RUN_MONGO_TESTS === '1';
const suffix = `${process.pid}_${Date.now()}`;
const sourceDb = `pg_backup_src_${suffix}`;
const targetDb = `pg_backup_dst_${suffix}`;
const keys = {
  IDENTITY_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
  IDENTITY_HMAC_KEY: crypto.randomBytes(32).toString('base64'),
  OTP_SECRET: crypto.randomBytes(32).toString('base64'),
  CSRF_SECRET: crypto.randomBytes(32).toString('base64'),
};

let memory = null;
let uri = process.env.TEST_MONGODB_URI || '';
if (RUN && !uri) {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  memory = await MongoMemoryServer.create();
  uri = memory.getUri();
}
test.after(async () => {
  if (memory) await memory.stop();
});

function configFor(dbName, dataDir) {
  return loadConfig({
    dataDir,
    env: {
      NODE_ENV: 'development',
      DATA_DIR: dataDir,
      MONGODB_URI: uri,
      MONGODB_DB: dbName,
      STORE_DRIVER: 'mongodb',
      MONITORING_ENABLED: 'false',
      ...keys,
    },
  });
}

test('Mongo backup and restore preserve documents, dates and TTL indexes', { skip: !RUN }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacyguard-dataops-'));
  const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacyguard-restore-'));
  const backupFile = path.join(dataDir, 'backup.json');
  const sourceConfig = configFor(sourceDb, dataDir);
  const source = await openStore(sourceConfig);
  let target = null;

  try {
    await ensureIndexes(source);
    await source.collection('users').insertOne({
      _id: 'backup-user',
      emailMasked: 'b***@example.com',
      status: 'active',
      createdAt: new Date('2026-01-02T03:04:05.000Z'),
    });
    await source.collection('sessions').insertOne({
      _id: 'backup-session',
      userId: 'backup-user',
      tokenHash: 'hash',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      lastSeenAt: '2026-01-02T03:04:05.000Z',
    });
    await source.collection('identities').insertOne({
      _id: 'backup-identity',
      userId: 'backup-user',
      type: 'email',
      maskedValue: 'b***@example.com',
      ciphertext: 'cipher',
      iv: 'iv',
      tag: 'tag',
      keyVersion: 1,
      mode: 'demo',
      verificationStatus: 'demo_verified',
      deletedAt: null,
    });

    const backup = await writeBackup(source, { config: sourceConfig, outFile: backupFile });
    assert.equal(backup.total, 3);
    assert.match(backup.digest, /^[a-f0-9]{64}$/);
    const parsed = EJSON.parse(fs.readFileSync(backupFile, 'utf8'));
    assert.ok(parsed.collections.sessions[0].expiresAt instanceof Date, 'backup keeps BSON dates');
    assert.ok(parsed.collections.users[0].createdAt instanceof Date);

    const targetConfig = configFor(targetDb, restoreDir);
    target = await openStore(targetConfig);
    const restored = await restoreBackup(target, { file: backupFile });
    assert.equal(restored.counts.users, 1);
    assert.equal(restored.replaced, false);

    const user = await target.collection('users').findOne({ _id: 'backup-user' });
    assert.equal(user.emailMasked, 'b***@example.com');
    const session = await target.collection('sessions').findOne({ _id: 'backup-session' });
    assert.ok(session.expiresAt instanceof Date, 'restore keeps BSON dates');
    assert.equal(session.expiresAt.toISOString(), '2030-01-01T00:00:00.000Z');
    const indexes = await target.db.collection('sessions').indexes();
    assert.ok(indexes.some((index) => index.name === 'ttl_session_expiry'));

    await assert.rejects(
      () => restoreBackup(target, { file: backupFile }),
      (error) => error.code === 'TARGET_NOT_EMPTY',
    );

    const replaced = await restoreBackup(target, { file: backupFile, force: true });
    assert.equal(replaced.replaced, true);
    assert.equal(await target.collection('users').countDocuments({}), 1);
  } finally {
    if (target?.db) await target.db.dropDatabase().catch(() => {});
    await target?.close().catch(() => {});
    if (source.db) await source.db.dropDatabase().catch(() => {});
    await source.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(restoreDir, { recursive: true, force: true });
  }
});
