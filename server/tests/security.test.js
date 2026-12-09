import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  IdentityVault,
  csrfTokenFor,
  generateOtp,
  hashPassword,
  maskEmail,
  maskPhone,
  normalizeEmail,
  normalizePhone,
  otpDigest,
  safeEqual,
  validatePassword,
  verifyPassword,
} from '../security.js';

test('password policy rejects weak input and accepts a strong passphrase', () => {
  assert.equal(validatePassword('short').ok, false);
  assert.equal(validatePassword('password1234').ok, false);
  assert.equal(validatePassword('aaaaaaaaaaaaaa').ok, false);
  assert.equal(validatePassword('correct horse battery staple').ok, true);
  assert.equal(validatePassword('x'.repeat(257)).ok, false);
});

test('scrypt hashes verify and corrupted records fail closed', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.match(hash, /^scrypt\$1\$32768\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery staple', hash), true);
  assert.equal(await verifyPassword('wrong password entirely', hash), false);
  assert.equal(await verifyPassword('correct horse battery staple', 'not-a-hash'), false);

  const parts = hash.split('$');
  parts[6] = Buffer.alloc(64, 1).toString('base64url');
  assert.equal(await verifyPassword('correct horse battery staple', parts.join('$')), false);

  const truncated = hash.split('$');
  truncated[5] = Buffer.alloc(4).toString('base64url');
  assert.equal(await verifyPassword('correct horse battery staple', truncated.join('$')), false);
});

test('OTP digests are bound to purpose, user, identity and expiry', () => {
  const secret = crypto.randomBytes(32).toString('base64');
  const base = {
    code: '123456',
    purpose: 'account_verify',
    userId: 'user-1',
    expiresAt: '2026-12-08T10:00:00.000Z',
  };
  const digest = otpDigest(secret, base);
  assert.equal(digest, otpDigest(secret, base));
  assert.notEqual(digest, otpDigest(secret, { ...base, purpose: 'identity_verify' }));
  assert.notEqual(digest, otpDigest(secret, { ...base, userId: 'user-2' }));
  assert.notEqual(digest, otpDigest(secret, { ...base, code: '654321' }));
  assert.match(generateOtp(), /^\d{6}$/);
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcdef'), false);
});

test('identity vault round-trips and rejects tampering or wrong context', () => {
  const vault = new IdentityVault({
    encryptionKey: crypto.randomBytes(32),
    hmacKey: crypto.randomBytes(32),
    keyVersion: 1,
  });
  const context = { userId: 'user-1', identityId: 'identity-1', type: 'email' };
  const sealed = vault.encrypt('person@example.com', context);
  assert.equal(vault.decrypt(sealed, context), 'person@example.com');

  assert.throws(() => vault.decrypt(sealed, { ...context, userId: 'user-2' }));
  assert.throws(() => vault.decrypt({ ...sealed, ciphertext: Buffer.from('tampered').toString('base64url') }, context));
  assert.throws(() => vault.decrypt({ ...sealed, keyVersion: 2 }, context));

  const lookupA = vault.lookup('person@example.com', { purpose: 'identity', userId: 'user-1' });
  const lookupB = vault.lookup('person@example.com', { purpose: 'identity', userId: 'user-2' });
  assert.notEqual(lookupA, lookupB);
  assert.match(lookupA, /^[A-Za-z0-9_-]{43}$/);
});

test('email and phone normalization preserves semantics and rejects malformed values', () => {
  assert.deepEqual(normalizeEmail(' Person@Example.COM '), {
    ok: true,
    value: 'Person@example.com',
    type: 'email',
  });
  assert.equal(normalizeEmail('no-at-sign').ok, false);
  assert.equal(normalizeEmail('a..b@example.com').ok, false);
  assert.equal(normalizeEmail('user@localhost').ok, false);
  assert.equal(normalizeEmail(`${'a'.repeat(65)}@example.com`).ok, false);

  assert.deepEqual(normalizePhone('+91 98765 43210'), { ok: true, value: '+919876543210', type: 'phone' });
  assert.equal(normalizePhone('9876543210').ok, false);
  assert.equal(normalizePhone('+01').ok, false);

  assert.equal(maskEmail('person@example.com'), 'p***@example.com');
  assert.equal(maskPhone('+919876543210'), '+91 ******3210');
});

test('CSRF tokens are deterministic per session hash and secret', () => {
  const secret = crypto.randomBytes(32).toString('base64');
  const token = csrfTokenFor(secret, 'session-hash');
  assert.equal(token, csrfTokenFor(secret, 'session-hash'));
  assert.notEqual(token, csrfTokenFor(secret, 'other-hash'));
  assert.notEqual(token, csrfTokenFor(crypto.randomBytes(32).toString('base64'), 'session-hash'));
});
