import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EJSON } from 'bson';
import { ensureIndexes } from './db.js';
import { BACKUP_COLLECTIONS } from './scripts/collections.js';

export function readBackup(file) {
  if (!fs.existsSync(file)) {
    throw Object.assign(new Error(`Backup file not found: ${file}`), { code: 'BACKUP_NOT_FOUND' });
  }
  let payload;
  try {
    payload = EJSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw Object.assign(new Error(`Backup file is not valid EJSON: ${error.message}`), {
      code: 'BACKUP_INVALID',
    });
  }
  if (payload?.format !== 'privacyguard-backup' || payload?.version !== 1 || typeof payload.collections !== 'object') {
    throw Object.assign(new Error('Unsupported backup format. Expected privacyguard-backup version 1.'), {
      code: 'BACKUP_INVALID',
    });
  }
  for (const [name, documents] of Object.entries(payload.collections)) {
    if (!BACKUP_COLLECTIONS.includes(name)) {
      throw Object.assign(new Error(`Backup contains an unknown collection: ${name}`), {
        code: 'BACKUP_INVALID',
      });
    }
    if (!Array.isArray(documents)) {
      throw Object.assign(new Error(`Backup collection ${name} is not an array.`), {
        code: 'BACKUP_INVALID',
      });
    }
  }
  return payload;
}

/** Writes a type-preserving EJSON dump and verifies it can be read back. */
export async function writeBackup(store, { config, outFile }) {
  const target = path.resolve(outFile);
  const payload = {
    format: 'privacyguard-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    source: { store: store.kind, database: config.dbName, release: config.releaseVersion },
    collections: {},
  };
  for (const name of BACKUP_COLLECTIONS) {
    payload.collections[name] = await store.collection(name).findMany({});
  }

  const serialized = EJSON.stringify(payload, { relaxed: false });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp`;
  fs.writeFileSync(temporary, serialized, { mode: 0o600 });
  fs.renameSync(temporary, target);

  const verify = readBackup(target);
  const counts = Object.fromEntries(
    BACKUP_COLLECTIONS.map((name) => [name, verify.collections[name]?.length ?? 0]),
  );
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (!total) throw Object.assign(new Error('Backup verification failed: the file is empty.'), { code: 'BACKUP_EMPTY' });

  const digest = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
  return { outFile: target, counts, total, digest };
}

/** Restores into an empty database, or replaces all collections when force is true. */
export async function restoreBackup(store, { file, force = false }) {
  const payload = readBackup(file);
  const existingUsers = await store.collection('users').countDocuments({});
  if (existingUsers > 0 && !force) {
    throw Object.assign(
      new Error(
        `Refusing to restore into a non-empty database (${existingUsers} users). ` +
          'Use an empty database, or pass --force to replace all collections in this backup.',
      ),
      { code: 'TARGET_NOT_EMPTY', existingUsers },
    );
  }

  const counts = {};
  for (const name of BACKUP_COLLECTIONS) {
    const documents = payload.collections[name] || [];
    if (force) await store.collection(name).deleteMany({});
    if (documents.length) {
      for (let index = 0; index < documents.length; index += 500) {
        await store.collection(name).insertMany(documents.slice(index, index + 500));
      }
    }
    counts[name] = documents.length;
  }
  await ensureIndexes(store);
  return { counts, replaced: existingUsers > 0 };
}
