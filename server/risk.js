export const RISK_POLICY_VERSION = '2026-12-08.1';

export const SEVERITY_ORDER = { unassessed: 0, low: 1, medium: 2, high: 3, critical: 4 };

const BASE_SCORE = {
  name: 15,
  username: 25,
  ip: 20,
  dob: 35,
  email: 40,
  phone: 40,
  address: 65,
  credentials: 90,
  financial: 90,
};

export const DATA_CLASS_LABELS = {
  name: 'Name',
  username: 'Username',
  ip: 'IP address',
  dob: 'Date of birth',
  email: 'Email address',
  phone: 'Phone number',
  address: 'Home address',
  credentials: 'Account credentials',
  financial: 'Financial information',
  unknown: 'Unclassified data',
};

export const ACTION_CATALOG = {
  CHANGE_AFFECTED_PASSWORD: {
    title: 'Change the affected password',
    detail:
      'Change the password on the affected account from the service’s own website, not from a link in an email. Do not reuse a password you have used elsewhere.',
    priority: 'high',
  },
  REVOKE_SESSIONS: {
    title: 'Sign out other sessions',
    detail:
      'Use the service’s security settings to sign out other devices and revoke active sessions you do not recognise.',
    priority: 'high',
  },
  ENABLE_MFA: {
    title: 'Turn on multi-factor authentication',
    detail: 'Enable an authenticator app or security key on the affected account and on your email account.',
    priority: 'high',
  },
  USE_UNIQUE_PASSWORDS: {
    title: 'Stop reusing passwords',
    detail: 'Use a password manager to give each account a different password.',
    priority: 'medium',
  },
  REVIEW_ACCOUNT_ACTIVITY: {
    title: 'Review recent account activity',
    detail: 'Check login history, recovery addresses and forwarding rules for changes you did not make.',
    priority: 'high',
  },
  REVIEW_SPAM_SETTINGS: {
    title: 'Tighten spam and filter settings',
    detail: 'Review filters that could hide security alerts, and be sceptical of unexpected messages to this address.',
    priority: 'medium',
  },
  WATCH_FOR_PHISHING: {
    title: 'Watch for targeted phishing',
    detail:
      'Exposed contact details make convincing phishing more likely. Never share one-time codes, and verify requests through official channels.',
    priority: 'medium',
  },
  CONTACT_CARRIER: {
    title: 'Contact your mobile carrier',
    detail:
      'Ask your carrier about a SIM-swap lock or account PIN. Use the number printed on your bill or the carrier’s official app.',
    priority: 'high',
  },
  CONTACT_PROVIDER: {
    title: 'Contact the service that held the data',
    detail: 'Use the provider’s official privacy or support channel to ask what it is doing about the exposure.',
    priority: 'medium',
  },
  CONTACT_BANK_IF_FRAUD: {
    title: 'Contact your bank through official channels',
    detail:
      'If financial data may be exposed, call the number on your card or statement. Do not use contact details from the breach itself.',
    priority: 'high',
  },
  REPORT_CYBERCRIME: {
    title: 'Report through an official channel',
    detail:
      'In India you can report suspected cyber fraud at cybercrime.gov.in. Reporting does not guarantee removal or a response.',
    priority: 'medium',
    link: 'https://cybercrime.gov.in/',
  },
  REVIEW_PUBLIC_PROFILES: {
    title: 'Review public profiles and directory listings',
    detail: 'Check social profiles and public directories for your address or date of birth and remove what you can.',
    priority: 'medium',
  },
};

const CLASS_ACTIONS = {
  email: ['REVIEW_ACCOUNT_ACTIVITY', 'REVIEW_SPAM_SETTINGS', 'WATCH_FOR_PHISHING', 'ENABLE_MFA'],
  phone: ['CONTACT_CARRIER', 'WATCH_FOR_PHISHING', 'REVIEW_SPAM_SETTINGS'],
  credentials: [
    'CHANGE_AFFECTED_PASSWORD',
    'REVOKE_SESSIONS',
    'ENABLE_MFA',
    'USE_UNIQUE_PASSWORDS',
    'REVIEW_ACCOUNT_ACTIVITY',
  ],
  financial: ['CONTACT_BANK_IF_FRAUD', 'REVIEW_ACCOUNT_ACTIVITY', 'REPORT_CYBERCRIME'],
  address: ['REVIEW_PUBLIC_PROFILES', 'WATCH_FOR_PHISHING', 'REPORT_CYBERCRIME'],
  name: ['REVIEW_PUBLIC_PROFILES'],
  username: ['ENABLE_MFA', 'USE_UNIQUE_PASSWORDS', 'REVIEW_PUBLIC_PROFILES'],
  dob: ['REVIEW_PUBLIC_PROFILES', 'WATCH_FOR_PHISHING'],
  ip: ['REVIEW_ACCOUNT_ACTIVITY'],
  unknown: ['CONTACT_PROVIDER', 'REPORT_CYBERCRIME'],
};

export function severityForScore(score) {
  if (!Number.isFinite(score)) return 'unassessed';
  if (score >= 80) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

export function assessRisk({ dataClasses = [], activeMisuseEvidence = false } = {}) {
  const unique = [...new Set(dataClasses.filter(Boolean))];
  const known = unique.filter((entry) => BASE_SCORE[entry] !== undefined);
  if (!known.length) {
    return {
      score: null,
      severity: 'unassessed',
      rationale: [
        {
          code: 'UNKNOWN_DATA_CLASS',
          text: 'The provider did not describe the exposed data in a category PrivacyGuard can score.',
        },
      ],
      policyVersion: RISK_POLICY_VERSION,
    };
  }

  const rationale = [];
  let score = Math.max(...known.map((entry) => BASE_SCORE[entry]));
  const highest = known.reduce((best, entry) => (BASE_SCORE[entry] > BASE_SCORE[best] ? entry : best), known[0]);
  rationale.push({
    code: `BASE_${highest.toUpperCase()}`,
    text: `Base severity for ${DATA_CLASS_LABELS[highest] || highest} exposure.`,
  });

  if (known.length > 1) {
    score += 10;
    rationale.push({
      code: 'MULTIPLE_CLASSES',
      text: `This record combines ${known.length} categories, which makes the data more useful to an attacker.`,
    });
  }
  if (known.includes('address') && (known.includes('phone') || known.includes('email') || known.includes('name'))) {
    score += 10;
    rationale.push({
      code: 'IDENTITY_COMBINATION',
      text: 'An address combined with contact or identity details increases the risk of impersonation.',
    });
  }
  if (activeMisuseEvidence) {
    score += 10;
    rationale.push({
      code: 'ACTIVE_MISUSE_EVIDENCE',
      text: 'Additional context indicates the data may already be in use.',
    });
  }

  score = Math.min(100, score);
  rationale.push({
    code: 'COVERAGE_CAVEAT',
    text: 'Severity estimates harm potential. It does not prove the record is currently published or that an account was taken over.',
  });

  return { score, severity: severityForScore(score), rationale, policyVersion: RISK_POLICY_VERSION };
}

export function priorityRank(priority) {
  return priority === 'high' ? 3 : priority === 'medium' ? 2 : 1;
}

export function actionsForClasses(dataClasses = []) {
  const ids = new Set();
  for (const dataClass of dataClasses) {
    for (const id of CLASS_ACTIONS[dataClass] || CLASS_ACTIONS.unknown) ids.add(id);
  }
  if (!ids.size) CLASS_ACTIONS.unknown.forEach((id) => ids.add(id));
  return [...ids]
    .map((id) => ({ id, ...ACTION_CATALOG[id] }))
    .filter((action) => action.title)
    .sort((left, right) => priorityRank(right.priority) - priorityRank(left.priority));
}

export function severityAtLeast(severity, threshold) {
  return (SEVERITY_ORDER[severity] || 0) >= (SEVERITY_ORDER[threshold] || 0);
}
