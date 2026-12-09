import { createContext } from './context.js';
import { createApp } from './app.js';
import { startWorkerLoop } from './jobs.js';

const ctx = await createContext();
const app = createApp(ctx);

for (const warning of ctx.config.warnings) console.warn(`[config] ${warning}`);

const server = app.listen(ctx.config.port, ctx.config.host, () => {
  console.log(`PrivacyGuard API listening on http://${ctx.config.host}:${ctx.config.port}`);
  console.log(`Store: ${ctx.store.kind} · AI: ${ctx.config.ai.configured ? 'external' : 'rules'} · Live scanning: ${ctx.config.breach.liveEnabled ? 'enabled' : 'disabled'}`);
});

let worker = null;
if (ctx.config.monitoring.inlineWorker) {
  worker = startWorkerLoop(ctx);
  console.log('Inline job worker started (INLINE_WORKER=true). Use npm run worker for a separate process.');
}

let closing = false;

async function shutdown(signal, exitCode = 0) {
  if (closing) return;
  closing = true;
  console.log(`Received ${signal}. Draining requests and jobs.`);

  const forceTimer = setTimeout(() => {
    console.error(`Shutdown exceeded ${ctx.config.shutdownTimeoutMs}ms; forcing exit.`);
    server.closeAllConnections?.();
    process.exit(1);
  }, ctx.config.shutdownTimeoutMs);
  forceTimer.unref();

  try {
    // Stop scheduling new job work and let an in-flight tick finish.
    await worker?.stop();

    const closed = new Promise((resolve) => server.close(resolve));
    // Keep-alive sockets would otherwise hold the server open until their timeout.
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), Math.max(1000, ctx.config.shutdownTimeoutMs - 4000)).unref?.();

    await closed;
    await ctx.close();
    clearTimeout(forceTimer);
    console.log('Shutdown complete.');
    process.exit(exitCode);
  } catch (error) {
    console.error(`Shutdown failed: ${error.message}`);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
  shutdown('unhandledRejection', 1);
});
