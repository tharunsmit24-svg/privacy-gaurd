import { normalizeEmail } from './security.js';

export class ProviderError extends Error {
  constructor(code, message, { retryable = false, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function mockProvider(ctx) {
  return {
    id: 'demo-source',
    name: 'PrivacyGuard demo source',
    mode: 'demo',
    types: ['email', 'phone'],
    reliability: 'synthetic fixture',
    coverageNote: 'Synthetic app-owned source. Every record is fictional.',
    async scan({ identity, userId }) {
      const records = await ctx.store.collection('demoSourceRecords').findMany({
        userId,
        demoIdentityId: identity._id,
        state: 'published',
      });
      return {
        provider: 'demo-source',
        checkedAt: new Date().toISOString(),
        status: 'success',
        coverageNote: 'Synthetic app-owned source. No external network request was made.',
        findings: records.map((record) => ({
          providerRecordKey: record.recordKey,
          sourceLabel: record.sourceLabel,
          breachDate: record.breachDate,
          dataClasses: record.dataClasses,
          matchStatus: 'exact-demo',
          matchMethod: 'exact normalized match against synthetic record',
          sourceReliability: 'synthetic fixture',
          coverageNote: 'Demo record created for this identity only.',
        })),
      };
    },
  };
}

export function hibpProvider(ctx) {
  return {
    id: 'hibp',
    name: 'Have I Been Pwned (breach intelligence)',
    mode: 'live',
    types: ['email'],
    reliability: 'commercial breach intelligence',
    coverageNote:
      'Known breach corpus for email addresses. This is not dark web monitoring, not phone lookup and not a removal service.',
    async scan({ identity }) {
      if (ctx.config.breach.provider !== 'hibp' || !ctx.config.breach.configured) {
        throw new ProviderError('PROVIDER_NOT_CONFIGURED', 'Have I Been Pwned is not configured.');
      }
      if (!ctx.config.breach.liveEnabled) {
        throw new ProviderError('LIVE_SCAN_DISABLED', 'Live scanning is disabled by configuration.');
      }
      const email = normalizeEmail(identity.normalizedValue);
      if (!email.ok) throw new ProviderError('UNSUPPORTED_IDENTITY', 'HIBP supports email addresses only.');
      const url = `https://haveibeenpwned.com/api/v3/breachedAccount/${encodeURIComponent(email.value)}?truncateResponse=false`;
      let response;
      try {
        response = await fetch(url, {
          headers: {
            'hibp-api-key': ctx.config.breach.apiKey,
            'user-agent': ctx.config.breach.userAgent,
            accept: 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
          redirect: 'error',
        });
      } catch (error) {
        throw new ProviderError('PROVIDER_UNAVAILABLE', 'The breach provider could not be reached.', {
          retryable: true,
        });
      }

      if (response.status === 404) {
        return {
          provider: 'hibp',
          checkedAt: new Date().toISOString(),
          status: 'success',
          coverageNote: 'No breach records were returned for this address in the HIBP corpus.',
          findings: [],
        };
      }
      if (response.status === 401 || response.status === 403) {
        throw new ProviderError('PROVIDER_AUTH_FAILED', 'The breach provider rejected the configured credentials.');
      }
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after')) || 60;
        throw new ProviderError('PROVIDER_RATE_LIMITED', 'The breach provider rate limit was reached.', {
          retryable: true,
          retryAfterSeconds: retryAfter,
        });
      }
      if (!response.ok) {
        throw new ProviderError('PROVIDER_UNAVAILABLE', `The breach provider returned HTTP ${response.status}.`, {
          retryable: response.status >= 500,
        });
      }
      const body = await response.json().catch(() => null);
      if (!Array.isArray(body)) {
        throw new ProviderError('PROVIDER_BAD_RESPONSE', 'The breach provider returned an unexpected response.');
      }
      return {
        provider: 'hibp',
        checkedAt: new Date().toISOString(),
        status: 'success',
        coverageNote: 'Known breach corpus only. Absence of a record is not proof of privacy.',
        findings: body.slice(0, 50).map((breach) => ({
          providerRecordKey: String(breach.Name || 'unknown'),
          sourceLabel: String(breach.Title || breach.Name || 'Known breach'),
          breachDate: breach.BreachDate ? iso(breach.BreachDate) : null,
          dataClasses: mapHibpDataClasses(breach.DataClasses),
          matchStatus: 'exact',
          matchMethod: 'provider account search for the verified email address',
          sourceReliability: 'commercial breach intelligence',
          coverageNote: `Breach reported by ${String(breach.Name || 'provider')}. This does not prove the record is currently published.`,
        })),
      };
    },
  };
}

export function mapHibpDataClasses(classes) {
  const map = {
    'Email addresses': 'email',
    Passwords: 'credentials',
    'Phone numbers': 'phone',
    'Physical addresses': 'address',
    'Names': 'name',
    'Dates of birth': 'dob',
    'IP addresses': 'ip',
    'Usernames': 'username',
    'Credit cards': 'financial',
    'Bank account numbers': 'financial',
  };
  const mapped = (Array.isArray(classes) ? classes : [])
    .map((entry) => map[entry] || (entry === 'Passwords' ? 'credentials' : null))
    .filter(Boolean);
  return [...new Set(mapped.length ? mapped : ['unknown'])];
}

export function providerList(ctx) {
  const providers = [mockProvider(ctx)];
  if (ctx.config.breach.provider === 'hibp') providers.push(hibpProvider(ctx));
  return providers;
}

export function publicProviderDto(ctx, provider) {
  const live = provider.mode === 'live';
  const configured =
    provider.id === 'demo-source'
      ? true
      : provider.id === 'hibp'
        ? Boolean(ctx.config.breach.configured && ctx.config.breach.liveEnabled)
        : false;
  return {
    id: provider.id,
    name: provider.name,
    mode: provider.mode,
    types: provider.types,
    reliability: provider.reliability,
    coverageNote: provider.coverageNote,
    configured,
    enabled: !live || configured,
    requiresLiveFlag: live,
  };
}
