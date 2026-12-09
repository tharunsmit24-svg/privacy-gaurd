import path from 'node:path';
import { loadConfig } from '../config.js';
import { openStore } from '../db.js';
import { restoreBackup } from '../data-ops.js';

const fileArg = process.argv.find((arg) => arg.startsWith('--file='))?.slice('--file='.length);
const force = process.argv.includes('--force');
const confirmed = process.argv.includes('--confirm=RESTORE');

if (!confirmed) {
  console.error('Refusing to restore without --confirm=RESTORE. This replaces data in the target database.');
  console.error('Usage: npm run restore -- --file=backups/privacyguard-....json --confirm=RESTORE [--force]');
  process.exit(2);
}
if (!fileArg) {
  console.error('Missing --file=path/to/backup.json.');
  process.exit(2);
}

const config = loadConfig();
const store = await openStore(config);

try {
  const result = await restoreBackup(store, { file: path.resolve(fileArg), force });
  console.log(`Restore complete into ${store.kind} (${config.dbName}).${result.replaced ? ' Existing collections were replaced.' : ''}`);
  for (const [name, count] of Object.entries(result.counts)) {
    if (count) console.log(`  ${name}: ${count}`);
  }
  console.log('Indexes rebuilt. Start the API and worker with the same key material used to create the backup, or encrypted identities will not decrypt.');
} catch (error) {
  console.error(error.message);
  process.exitCode = error.code === 'TARGET_NOT_EMPTY' ? 3 : 1;
} finally {
  await store.close();
}
