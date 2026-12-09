import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

export const PASSWORD_PARAMS = Object.freeze({
  N: 32768,
  r: 8,
  p: 1,
  keyLen: 64,
  saltLen: 16,
  maxmem: 64 * 1024 * 1024,
  version: 1,
});

const BLOCKED_PASSWORDS = new Set([
  'password1234',
  'password12345',
  '123456789012',
  'qwertyuiop123',
  'letmein12345',
  'iloveyou1234',
  'admin12345678',
]);

export function validatePassword(password) {
  if (typeof password !== 'string') return { ok: false, reason: 'Password is required.' };
  if (Buffer.byteLength(password, 'utf8') < 12) {
    return { ok: false, reason: 'Use at least 12 characters.' };
  }
  if (Buffer.byteLength(password, 'utf8') > 256) {
    return { ok: false, reason: 'Password must be 256 bytes or fewer.' };
  }
  if (password.trim().length === 0 || /^\s+$/.test(password)) {
    return { ok: false, reason: 'Password cannot be only spaces.' };
  }
  if (/^(.)\1+$/.test(password)) {
    return { ok: false, reason: 'Choose a password with more variety.' };
  }
  if (BLOCKED_PASSWORDS.has(password.toLowerCase())) {
    return { ok: false, reason: 'That password is too common. Choose another.' };
  }
  return { ok: true };
}

export async function hashPassword(password) {
  const policy = validatePassword(password);
  if (!policy.ok) throw new Error(policy.reason);
  const salt = crypto.randomBytes(PASSWORD_PARAMS.saltLen);
  const key = await scryptAsync(password.normalize('NFKC'), salt, PASSWORD_PARAMS.keyLen, {
    N: PASSWORD_PARAMS.N,
    r: PASSWORD_PARAMS.r,
    p: PASSWORD_PARAMS.p,
    maxmem: PASSWORD_PARAMS.maxmem,
  });
  return [
    'scrypt',
    PASSWORD_PARAMS.version,
    PASSWORD_PARAMS.N,
    PASSWORD_PARAMS.r,
    PASSWORD_PARAMS.p,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(password, stored) {
  try {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 7 || parts[0] !== 'scrypt') return false;
    if (Number(parts[1]) !== PASSWORD_PARAMS.version) return false;
    if (Number(parts[2]) !== PASSWORD_PARAMS.N) return false;
    if (Number(parts[3]) !== PASSWORD_PARAMS.r) return false;
    if (Number(parts[4]) !== PASSWORD_PARAMS.p) return false;
    const salt = Buffer.from(parts[5], 'base64url');
    const expected = Buffer.from(parts[6], 'base64url');
    if (salt.length !== PASSWORD_PARAMS.saltLen || expected.length !== PASSWORD_PARAMS.keyLen) return false;
    const actual = await scryptAsync(password.normalize('NFKC'), salt, PASSWORD_PARAMS.keyLen, {
      N: PASSWORD_PARAMS.N,
      r: PASSWORD_PARAMS.r,
      p: PASSWORD_PARAMS.p,
      maxmem: PASSWORD_PARAMS.maxmem,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Base64(value) {
  return crypto.createHash('sha256').update(String(value)).digest('base64url');
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function csrfTokenFor(secret, tokenHash) {
  return crypto.createHmac('sha256', String(secret)).update(`csrf:v1:${tokenHash}`).digest('base64url');
}

export function generateOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function otpDigest(secret, { code, purpose, userId, identityId = '-', expiresAt }) {
  return crypto
    .createHmac('sha256', String(secret))
    .update(`otp:v1:${purpose}:${userId}:${identityId}:${expiresAt}:${code}`)
    .digest('base64url');
}

export function recoveryDigest(secret, { token, userId, expiresAt }) {
  return crypto
    .createHmac('sha256', String(secret))
    .update(`recovery:v1:${userId}:${expiresAt}:${token}`)
    .digest('base64url');
}

function keyBuffer(value, name) {
  if (!value) throw new Error(`${name} is not configured.`);
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'base64');
  if (buffer.length !== 32) throw new Error(`${name} must be 32 bytes.`);
  return buffer;
}

export class IdentityVault {
  constructor({ encryptionKey, hmacKey, keyVersion = 1 }) {
    this.encKey = keyBuffer(encryptionKey, 'IDENTITY_ENCRYPTION_KEY');
    this.hmacKey = keyBuffer(hmacKey, 'IDENTITY_HMAC_KEY');
    this.keyVersion = keyVersion;
  }

  #aad({ userId, identityId, type }) {
    return Buffer.from(`${userId}|${identityId}|${type}|v${this.keyVersion}`, 'utf8');
  }

  encrypt(plaintext, context) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encKey, iv);
    cipher.setAAD(this.#aad(context));
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return {
      ciphertext: ciphertext.toString('base64url'),
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      keyVersion: this.keyVersion,
    };
  }

  decrypt(sealed, context) {
    if (!sealed || Number(sealed.keyVersion) !== this.keyVersion) {
      throw new Error('KEY_VERSION_UNSUPPORTED');
    }
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.encKey,
      Buffer.from(sealed.iv, 'base64url'),
    );
    decipher.setAAD(this.#aad(context));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  lookup(normalizedValue, { purpose, userId }) {
    return crypto
      .createHmac('sha256', this.hmacKey)
      .update(`lookup:v1:${purpose}:${userId}:${normalizedValue}`)
      .digest('base64url');
  }
}

export function normalizeEmail(input) {
  if (typeof input !== 'string') return { ok: false, reason: 'Enter an email address.' };
  const value = input.trim();
  if (value.length > 254) return { ok: false, reason: 'Email address is too long.' };
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return { ok: false, reason: 'Enter a complete email address.' };
  const local = value.slice(0, at);
  const domain = value.slice(at + 1).toLowerCase();
  if (local.length > 64) return { ok: false, reason: 'Email local part is too long.' };
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) {
    return { ok: false, reason: 'Email address contains unsupported characters.' };
  }
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return { ok: false, reason: 'Email address is not valid.' };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
    return { ok: false, reason: 'Email domain is not valid.' };
  }
  return { ok: true, value: `${local}@${domain}`, type: 'email' };
}

export function normalizePhone(input) {
  if (typeof input !== 'string') return { ok: false, reason: 'Enter a phone number.' };
  const compact = input.replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(compact)) {
    return {
      ok: false,
      reason: 'Use international format with a country calling code, for example +919876543210.',
    };
  }
  return { ok: true, value: compact, type: 'phone' };
}

export function normalizeIdentity(type, value) {
  if (type === 'email') return normalizeEmail(value);
  if (type === 'phone') return normalizePhone(value);
  return { ok: false, reason: 'Identity type must be email or phone.' };
}

export function maskEmail(email) {
  const value = String(email);
  const at = value.lastIndexOf('@');
  if (at < 1) return '***';
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const visible = local.slice(0, 1);
  return `${visible}***@${domain}`;
}

export function maskPhone(phone) {
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 8) return '+** ******';
  return `+${digits.slice(0, 2)} ******${digits.slice(-4)}`;
}

export function maskIdentity(type, value) {
  return type === 'phone' ? maskPhone(value) : maskEmail(value);
}

export function fingerprint(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}
