import { createContext } from './context.js';
import { maybePrune, processJobsOnce, runSchedulerTick } from './jobs.js';

const ctx = await createContext();
const workerId = `worker-${process.pid}`;
let running = false;
let stopping = false;
let schedulerCounter = 0;
let active = Promise.resolve();

for (const warning of ctx.config.warnings) console.warn(`[config] ${warning}`);
console.log(`PrivacyGuard worker ${workerId} started · store: ${ctx.store.kind} · poll: ${ctx.config.monitoring.pollMs}ms`);

function tick() {
  if (running || stopping) return;
  running = true;
  active = (async () => {
    try {
      await processJobsOnce(ctx, { workerId, limit: 5 });
      schedulerCounter += 1;
      if (schedulerCounter % 5 === 0) {
        await runSchedulerTick(ctx);
        await maybePrune(ctx);
      }
    } catch (error) {
      console.error(`Worker tick failed: ${error.message}`);
    } finally {
      running = false;
    }
  })();
}

const timer = setInterval(tick, ctx.config.monitoring.pollMs);
void tick();

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  console.log(`Worker received ${signal}. Finishing the active tick.`);
  const forced = setTimeout(() => {
    console.error('Worker shutdown timed out; exiting with active work unfinished.');
    process.exit(1);
  }, ctx.config.shutdownTimeoutMs);
  forced.unref();
  await active;
  await ctx.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
