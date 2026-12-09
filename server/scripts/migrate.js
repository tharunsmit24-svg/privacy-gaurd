import { loadConfig } from '../config.js';
import { ensureIndexes, openStore, safeMongoUri } from '../db.js';

const config = loadConfig();
const store = await openStore(config);
console.log(`Store: ${store.kind} (${safeMongoUri(config.mongoUri)} / ${config.dbName})`);
await ensureIndexes(store);
console.log('Indexes are up to date. No documents were modified.');

const collections = [
  'users',
  'sessions',
  'identities',
  'consents',
  'verificationChallenges',
  'scans',
  'findings',
  'removals',
  'removalEvents',
  'verificationEvidence',
  'monitorSubscriptions',
  'jobs',
  'notifications',
  'demoSourceRecords',
  'auditEvents',
];
for (const name of collections) {
  const count = await store.collection(name).countDocuments({});
  console.log(`  ${name}: ${count}`);
}
await store.close();
