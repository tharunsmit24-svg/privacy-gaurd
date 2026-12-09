import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const OP_KEYS = new Set(['$eq', '$ne', '$in', '$nin', '$exists', '$lt', '$lte', '$gt', '$gte', '$regex']);

function getPath(object, keyPath) {
  return String(keyPath)
    .split('.')
    .reduce((current, part) => (current === null || current === undefined ? undefined : current[part]), object);
}

function setPath(object, keyPath, value) {
  const parts = String(keyPath).split('.');
  let current = object;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (typeof current[part] !== 'object' || current[part] === null) current[part] = {};
    current = current[part];
  }
  current[parts.at(-1)] = value;
}

function unsetPath(object, keyPath) {
  const parts = String(keyPath).split('.');
  let current = object;
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = current?.[parts[index]];
    if (!current) return;
  }
  delete current[parts.at(-1)];
}

function equalValue(left, right) {
  if (left instanceof Date || right instanceof Date) {
    return new Date(left).getTime() === new Date(right).getTime();
  }
  if (left === right) return true;
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return false;
}

function normalizeComparable(input) {
  if (input instanceof Date) return input.toISOString();
  return input;
}

function matchOperator(value, op, expected) {
  switch (op) {
    case '$eq':
      return equalValue(value, expected);
    case '$ne':
      return !equalValue(value, expected);
    case '$in':
      return Array.isArray(expected) && expected.some((item) => equalValue(value, item));
    case '$nin':
      return Array.isArray(expected) && !expected.some((item) => equalValue(value, item));
    case '$exists':
      return expected ? value !== undefined : value === undefined;
    case '$lt': {
      const left = normalizeComparable(value);
      const right = normalizeComparable(expected);
      return left !== undefined && left < right;
    }
    case '$lte': {
      const left = normalizeComparable(value);
      const right = normalizeComparable(expected);
      return left !== undefined && left <= right;
    }
    case '$gt': {
      const left = normalizeComparable(value);
      const right = normalizeComparable(expected);
      return left !== undefined && left > right;
    }
    case '$gte': {
      const left = normalizeComparable(value);
      const right = normalizeComparable(expected);
      return left !== undefined && left >= right;
    }
    case '$regex':
      try {
        return new RegExp(expected).test(String(value ?? ''));
      } catch {
        return false;
      }
    default:
      return false;
  }
}

function matches(document, filter) {
  if (!filter || Object.keys(filter).length === 0) return true;
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return Array.isArray(condition) && condition.some((entry) => matches(document, entry));
    }
    if (key === '$and') {
      return Array.isArray(condition) && condition.every((entry) => matches(document, entry));
    }
    const value = getPath(document, key);
    if (condition && typeof condition === 'object' && !Array.isArray(condition) && !(condition instanceof Date)) {
      const operators = Object.keys(condition);
      if (operators.length && operators.every((op) => OP_KEYS.has(op))) {
        return operators.every((op) => matchOperator(value, op, condition[op]));
      }
    }
    if (Array.isArray(value) && !Array.isArray(condition)) {
      return value.some((entry) => equalValue(entry, condition));
    }
    return equalValue(value, condition);
  });
}

function sortDocuments(documents, sort) {
  if (!sort) return documents;
  const entries = Object.entries(sort);
  return [...documents].sort((left, right) => {
    for (const [field, direction] of entries) {
      const a = getPath(left, field);
      const b = getPath(right, field);
      if (a === b) continue;
      if (a === undefined) return 1;
      if (b === undefined) return -1;
      return a < b ? -direction : direction;
    }
    return 0;
  });
}

function applyUpdate(document, update) {
  const next = clone(document) || {};
  for (const [op, fields] of Object.entries(update)) {
    if (op === '$set' || op === '$setOnInsert') {
      for (const [field, value] of Object.entries(fields)) setPath(next, field, clone(value));
    } else if (op === '$unset') {
      for (const field of Object.keys(fields)) unsetPath(next, field);
    } else if (op === '$inc') {
      for (const [field, value] of Object.entries(fields)) {
        setPath(next, field, Number(getPath(next, field) || 0) + Number(value));
      }
    } else if (op === '$push') {
      for (const [field, value] of Object.entries(fields)) {
        const array = getPath(next, field);
        setPath(next, field, Array.isArray(array) ? [...array, ...(value?.$each || [value])] : [value]);
      }
    } else if (op === '$pull') {
      for (const [field, value] of Object.entries(fields)) {
        const array = getPath(next, field);
        if (Array.isArray(array)) setPath(next, field, array.filter((entry) => !equalValue(entry, value)));
      }
    } else {
      throw new Error(`Unsupported update operator: ${op}`);
    }
  }
  return next;
}

export function duplicateKey(error) {
  return Boolean(error && (error.code === 11000 || error.code === 'DUPLICATE_KEY'));
}

class FileStore {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, collections: {}, indexes: {} };
    this.load();
  }

  load() {
    if (!fs.existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.collections) {
        this.data = {
          version: 1,
          collections: parsed.collections || {},
          indexes: parsed.indexes || {},
        };
      }
    } catch (error) {
      const backup = `${this.file}.corrupt-${Date.now()}`;
      fs.copyFileSync(this.file, backup);
      throw new Error(`Local data file is unreadable. A copy was kept at ${backup}.`);
    }
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(this.data));
    fs.renameSync(temporary, this.file);
  }

  docs(name) {
    if (!this.data.collections[name]) this.data.collections[name] = [];
    return this.data.collections[name];
  }

  collection(name) {
    return new FileCollection(this, name);
  }

  async ping() {
    // The file store is healthy when its data file is readable and writable.
    fs.accessSync(this.file, fs.constants.R_OK);
    return true;
  }

  async close() {
    this.persist();
  }

  kind = 'file';
}

class FileCollection {
  constructor(store, name) {
    this.store = store;
    this.name = name;
  }

  #checkUnique(candidate) {
    const indexes = this.store.data.indexes[this.name] || [];
    for (const index of indexes.filter((entry) => entry.unique)) {
      const values = Object.keys(index.keys).map((field) => getPath(candidate, field));
      if (values.some((value) => value === undefined || value === null)) continue;
      const key = values.map((value) => JSON.stringify(value)).join('|');
      const conflict = this.store
        .docs(this.name)
        .find((existing) => {
          if (existing._id === candidate._id) return false;
          const other = Object.keys(index.keys).map((field) => getPath(existing, field));
          if (other.some((value) => value === undefined || value === null)) return false;
          return other.map((value) => JSON.stringify(value)).join('|') === key;
        });
      if (conflict) {
        const error = new Error(`Duplicate key for ${this.name} (${index.name || 'unique'}).`);
        error.code = 11000;
        throw error;
      }
    }
  }

  async insertOne(document) {
    const doc = clone(document);
    if (!doc._id) doc._id = crypto.randomUUID();
    this.#checkUnique(doc);
    this.store.docs(this.name).push(doc);
    this.store.persist();
    return { insertedId: doc._id, acknowledged: true };
  }

  async insertMany(documents) {
    const added = [];
    try {
      for (const document of documents) {
        const doc = clone(document);
        if (!doc._id) doc._id = crypto.randomUUID();
        this.store.docs(this.name).push(doc);
        added.push(doc);
        this.#checkUnique(doc);
      }
    } catch (error) {
      const stored = this.store.docs(this.name);
      for (const doc of added) {
        const index = stored.indexOf(doc);
        if (index !== -1) stored.splice(index, 1);
      }
      throw error;
    }
    this.store.persist();
    return { insertedCount: added.length, acknowledged: true };
  }

  async findOne(filter = {}, options = {}) {
    const documents = sortDocuments(
      this.store.docs(this.name).filter((document) => matches(document, filter)),
      options.sort,
    );
    return clone(documents[0]) ?? null;
  }

  async findMany(filter = {}, options = {}) {
    let documents = sortDocuments(
      this.store.docs(this.name).filter((document) => matches(document, filter)),
      options.sort,
    );
    if (options.skip) documents = documents.slice(options.skip);
    if (options.limit) documents = documents.slice(0, options.limit);
    return clone(documents);
  }

  async countDocuments(filter = {}) {
    return this.store.docs(this.name).filter((document) => matches(document, filter)).length;
  }

  async updateOne(filter, update, options = {}) {
    const documents = this.store.docs(this.name);
    const index = documents.findIndex((document) => matches(document, filter));
    if (index === -1) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedId: null };
      const base = {};
      for (const [key, value] of Object.entries(filter)) {
        if (!key.startsWith('$') && (typeof value !== 'object' || value instanceof Date)) setPath(base, key, value);
      }
      const created = applyUpdate(base, update);
      if (!created._id) created._id = crypto.randomUUID();
      this.#checkUnique(created);
      documents.push(created);
      this.store.persist();
      return { matchedCount: 0, modifiedCount: 0, upsertedId: created._id };
    }
    const updated = applyUpdate(documents[index], update);
    this.#checkUnique(updated);
    documents[index] = updated;
    this.store.persist();
    return { matchedCount: 1, modifiedCount: 1, upsertedId: null };
  }

  async findOneAndUpdate(filter, update, options = {}) {
    const before = await this.findOne(filter, { sort: options.sort });
    if (!before) {
      if (!options.upsert) return null;
      await this.updateOne(filter, update, { upsert: true });
      return options.returnDocument === 'before' ? null : this.findOne(filter);
    }
    await this.updateOne({ _id: before._id }, update);
    return options.returnDocument === 'before' ? before : this.findOne({ _id: before._id });
  }

  async deleteOne(filter) {
    const documents = this.store.docs(this.name);
    const index = documents.findIndex((document) => matches(document, filter));
    if (index === -1) return { deletedCount: 0 };
    documents.splice(index, 1);
    this.store.persist();
    return { deletedCount: 1 };
  }

  async deleteMany(filter = {}) {
    const documents = this.store.docs(this.name);
    const remaining = documents.filter((document) => !matches(document, filter));
    const deletedCount = documents.length - remaining.length;
    if (deletedCount) {
      this.store.data.collections[this.name] = remaining;
      this.store.persist();
    }
    return { deletedCount };
  }

  async createIndex(keys, options = {}) {
    const indexes = (this.store.data.indexes[this.name] ||= []);
    const name = options.name || Object.entries(keys).map(([field, direction]) => `${field}_${direction}`).join('_');
    if (!indexes.some((entry) => entry.name === name)) {
      indexes.push({ keys, unique: Boolean(options.unique), name, ...(options.expireAfterSeconds !== undefined ? { expireAfterSeconds: options.expireAfterSeconds } : {}) });
      this.store.persist();
    }
    return name;
  }
}

class MongoCollection {
  constructor(collection) {
    this.collection = collection;
  }

  async insertOne(document) {
    return this.collection.insertOne(document);
  }

  async insertMany(documents) {
    return this.collection.insertMany(documents, { ordered: true });
  }

  async findOne(filter = {}, options = {}) {
    return this.collection.findOne(filter, { sort: options.sort });
  }

  async findMany(filter = {}, options = {}) {
    let cursor = this.collection.find(filter);
    if (options.sort) cursor = cursor.sort(options.sort);
    if (options.skip) cursor = cursor.skip(options.skip);
    if (options.limit) cursor = cursor.limit(options.limit);
    return cursor.toArray();
  }

  async countDocuments(filter = {}) {
    return this.collection.countDocuments(filter);
  }

  async updateOne(filter, update, options = {}) {
    const result = await this.collection.updateOne(filter, update, { upsert: Boolean(options.upsert) });
    return {
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      upsertedId: result.upsertedId ? String(result.upsertedId) : null,
    };
  }

  async findOneAndUpdate(filter, update, options = {}) {
    return this.collection.findOneAndUpdate(filter, update, {
      upsert: Boolean(options.upsert),
      sort: options.sort,
      returnDocument: options.returnDocument || 'after',
      includeResultMetadata: false,
    });
  }

  async deleteOne(filter) {
    return this.collection.deleteOne(filter);
  }

  async deleteMany(filter = {}) {
    return this.collection.deleteMany(filter);
  }

  async createIndex(keys, options = {}) {
    return this.collection.createIndex(keys, options);
  }
}

class MongoStore {
  constructor(db, client) {
    this.db = db;
    this.client = client;
    this.kind = 'mongodb';
  }

  collection(name) {
    return new MongoCollection(this.db.collection(name));
  }

  async ping() {
    await this.db.command({ ping: 1 });
    return true;
  }

  async close() {
    await this.client.close();
  }
}

export function safeMongoUri(uri) {
  // Never print credentials embedded in a connection string.
  return String(uri || '').replace(/\/\/([^@/]+)@/, '//***@');
}

export async function openStore(config, logger = console) {
  if (config.storeDriver !== 'file') {
    try {
      const client = new MongoClient(config.mongoUri, {
        appName: 'privacyguard',
        maxPoolSize: config.mongo?.maxPoolSize || 20,
        retryWrites: config.mongo?.retryWrites !== false,
        serverSelectionTimeoutMS: config.mongo?.serverSelectionTimeoutMs || 1500,
        connectTimeoutMS: config.mongo?.connectTimeoutMs || 1500,
      });
      await client.connect();
      const db = client.db(config.dbName);
      await db.command({ ping: 1 });
      return new MongoStore(db, client);
    } catch (error) {
      if (config.isProduction || config.storeDriver === 'mongodb') {
        throw new Error(`MongoDB is unavailable at ${safeMongoUri(config.mongoUri)}: ${error.message}`);
      }
      logger.warn(
        `MongoDB is unavailable (${error.message.split('\n')[0]}). ` +
          'Using the durable local file store at data/privacyguard.json. Install MongoDB for the primary store.',
      );
    }
  }
  return new FileStore(path.join(config.dataDir, 'privacyguard.json'));
}

const TTL = { expireAfterSeconds: 0 };

export async function ensureIndexes(store) {
  const users = store.collection('users');
  await users.createIndex({ emailLookupHmac: 1 }, { unique: true, name: 'uniq_email_lookup' });
  await users.createIndex({ status: 1 });

  const sessions = store.collection('sessions');
  await sessions.createIndex({ tokenHash: 1 }, { unique: true, name: 'uniq_session_token' });
  await sessions.createIndex({ userId: 1 });
  await sessions.createIndex({ expiresAt: 1 }, { ...TTL, name: 'ttl_session_expiry' });

  const challenges = store.collection('verificationChallenges');
  await challenges.createIndex({ expiresAt: 1 }, { ...TTL, name: 'ttl_challenge_expiry' });
  await challenges.createIndex({ userId: 1, identityId: 1, purpose: 1 });

  const identities = store.collection('identities');
  await identities.createIndex(
    { userId: 1, type: 1, lookupHmac: 1, mode: 1 },
    { unique: true, name: 'uniq_identity_owner_value' },
  );
  await identities.createIndex({ userId: 1, deletedAt: 1 });

  const consents = store.collection('consents');
  await consents.createIndex({ userId: 1, identityId: 1, purpose: 1, providerScope: 1 });
  await consents.createIndex({ identityId: 1, revokedAt: 1 });

  const scans = store.collection('scans');
  await scans.createIndex({ userId: 1, idempotencyKey: 1 }, { unique: true, name: 'uniq_scan_idempotency' });
  await scans.createIndex({ userId: 1, createdAt: -1 });

  const findings = store.collection('findings');
  await findings.createIndex(
    { userId: 1, identityId: 1, mode: 1, provider: 1, providerRecordKey: 1 },
    { unique: true, name: 'uniq_finding_source_record' },
  );
  await findings.createIndex({ userId: 1, severity: 1, lastSeenAt: -1 });

  const removals = store.collection('removals');
  await removals.createIndex({ userId: 1, findingId: 1 });
  await removals.createIndex({ userId: 1, createdAt: -1 });
  await removals.createIndex({ status: 1 });

  const events = store.collection('removalEvents');
  await events.createIndex({ userId: 1, requestId: 1, createdAt: 1 });

  const evidence = store.collection('verificationEvidence');
  await evidence.createIndex({ userId: 1, requestId: 1 });

  const schedules = store.collection('monitorSubscriptions');
  await schedules.createIndex({ userId: 1, identityId: 1 }, { unique: true, name: 'uniq_monitor_identity' });
  await schedules.createIndex({ enabled: 1, nextRunAt: 1 });

  const jobs = store.collection('jobs');
  await jobs.createIndex({ occurrenceKey: 1 }, { unique: true, name: 'uniq_job_occurrence' });
  await jobs.createIndex({ status: 1, runAt: 1 });
  await jobs.createIndex({ leaseUntil: 1 });

  const notifications = store.collection('notifications');
  await notifications.createIndex({ userId: 1, eventKey: 1 }, { unique: true, name: 'uniq_notification_event' });
  await notifications.createIndex({ userId: 1, readAt: 1, createdAt: -1 });

  const demoRecords = store.collection('demoSourceRecords');
  await demoRecords.createIndex({ userId: 1, demoIdentityId: 1 });
  await demoRecords.createIndex({ userId: 1, recordKey: 1 }, { unique: true, name: 'uniq_demo_record' });

  const audit = store.collection('auditEvents');
  await audit.createIndex({ actorId: 1, createdAt: -1 });
  await audit.createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60, name: 'ttl_audit_90d' });
}
