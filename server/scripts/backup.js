import path from 'node:path';
import { loadConfig } from '../config.js';
import { openStore } from '../db.js';
import { writeBackup } from '../data-ops.js';

const outArg = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);
const config = loadConfig();
const store = await openStore(config);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = path.resolve(outArg || path.join(config.root, 'backups', `privacyguard-${stamp}.json`));

try {
  const result = await writeBackup(store, { config, outFile });
  console.log(`Backup written: ${result.outFile}`);
  console.log(`Store: ${store.kind} · documents: ${result.total} · sha256: ${result.digest}`);
  for (const [name, count] of Object.entries(result.counts)) console.log(`  ${name}: ${count}`);
  console.log('This file contains encrypted identities and password/session hashes. Store it encrypted, restrict access, and never commit it.');
} catch (error) {
  console.error(`Backup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
