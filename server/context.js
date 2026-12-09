import { loadConfig } from './config.js';
import { ensureIndexes, openStore } from './db.js';
import { createMailer } from './mailer.js';
import { IdentityVault, hashPassword } from './security.js';

export async function createContext(overrides = {}) {
  const config = overrides.config || loadConfig();
  const store = overrides.store || (await openStore(config));
  await ensureIndexes(store);
  const vault = overrides.vault || new IdentityVault(config.keys);
  const mailer = overrides.mailer || createMailer(config);
  const clock = overrides.clock || (() => new Date());
  const logger = overrides.logger || console;
  const dummyHash = overrides.dummyHash || (await hashPassword('PrivacyGuard-dummy-password-2026'));
  return {
    config,
    store,
    vault,
    mailer,
    clock,
    logger,
    dummyHash,
    async close() {
      await store.close();
    },
  };
}
