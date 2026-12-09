import test from 'node:test';

const externalUri = process.env.TEST_MONGODB_URI;
const requested = process.env.RUN_MONGO_TESTS === '1';

if (externalUri) {
  // CI provides a MongoDB service; integration.test.js reads TEST_MONGODB_URI.
  await import('./integration.test.js?store=mongodb-ci');
} else if (requested) {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const memory = await MongoMemoryServer.create({ instance: { dbName: 'privacyguard_mongo_test' } });
  process.env.TEST_MONGODB_URI = memory.getUri();
  process.env.TEST_MONGODB_DB = 'privacyguard_mongo_test';
  test.after(async () => {
    await memory.stop();
  });
  await import('./integration.test.js?store=mongodb-embedded');
} else {
  test('MongoDB integration suite', { skip: 'Set RUN_MONGO_TESTS=1 or TEST_MONGODB_URI to run against MongoDB.' }, () => {});
}
