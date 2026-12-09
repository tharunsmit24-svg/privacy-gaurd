import { loadConfig } from '../config.js';
import { createContext } from '../context.js';
import { pruneExpiredData } from '../jobs.js';

const ctx = await createContext();
try {
  const counts = await pruneExpiredData(ctx);
  console.log(`Store: ${ctx.store.kind}`);
  console.log('Retention prune complete. Counts are deleted documents per collection:');
  for (const [name, count] of Object.entries(counts)) console.log(`  ${name}: ${count}`);
} finally {
  await ctx.close();
}
