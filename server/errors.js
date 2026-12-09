export class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (code, message) => new AppError(400, code, message);
export const unauthorized = (message = 'Sign in to continue.') => new AppError(401, 'UNAUTHENTICATED', message);
export const forbidden = (code, message) => new AppError(403, code, message);
export const notFound = (message = 'Not found.') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (code, message) => new AppError(409, code, message);
export const unavailable = (code, message) => new AppError(503, code, message);

export function assert(condition, factory) {
  if (!condition) throw factory();
}

export function requireString(value, { field, min = 1, max = 500 } = {}) {
  if (typeof value !== 'string') throw badRequest('INVALID_INPUT', `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw badRequest('INVALID_INPUT', `${field} is too short.`);
  if (trimmed.length > max) throw badRequest('INVALID_INPUT', `${field} is too long (maximum ${max}).`);
  return trimmed;
}

export function optionalString(value, { field, max = 500 } = {}) {
  if (value === undefined || value === null || value === '') return '';
  return requireString(value, { field, max });
}

export function requireEnum(value, allowed, field) {
  if (!allowed.includes(value)) {
    throw badRequest('INVALID_INPUT', `${field} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

export function requireBoolean(value, field) {
  if (typeof value !== 'boolean') throw badRequest('INVALID_INPUT', `${field} must be true or false.`);
  return value;
}
