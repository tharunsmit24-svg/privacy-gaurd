import { createContext } from '../context.js';
import { register } from '../services/auth.js';
import { createDemoIdentity } from '../services/identities.js';
import { grantConsent } from '../services/consent.js';

const email = process.env.DEMO_SEED_EMAIL || 'demo@example.com';
const password = process.env.DEMO_SEED_PASSWORD;
if (!password || password.length < 12) {
  console.error('Set DEMO_SEED_PASSWORD (at least 12 characters) before seeding. The password is never printed.');
  process.exit(1);
}

const ctx = await createContext();
try {
  const { user } = await register(ctx, { email, password });
  const identity = await createDemoIdentity(ctx, user, { type: 'email' });
  await grantConsent(ctx, user, {
    identityId: identity.id,
    purpose: 'manual_scan',
    providerScope: 'demo-source',
    disclosureVersion: 'seed-script',
  });
  console.log(`Seeded demo account ${email} with one synthetic identity. Sign in and run a demo scan.`);
} catch (error) {
  console.error(`Seed failed: ${error.code || error.message}`);
  process.exitCode = 1;
} finally {
  await ctx.close();
}
