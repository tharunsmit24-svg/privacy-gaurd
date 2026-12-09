const dateFormatter = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const dateTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return dateFormatter.format(date);
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return dateTimeFormatter.format(date);
}

export function timeAgo(value) {
  if (!value) return '—';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '—';
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 45) return 'just now';
  if (seconds < 90) return 'a minute ago';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return formatDate(value);
}

export function timeUntil(value) {
  if (!value) return 'not scheduled';
  const target = new Date(value).getTime();
  if (Number.isNaN(target)) return 'not scheduled';
  const seconds = Math.round((target - Date.now()) / 1000);
  if (seconds <= 0) return 'due now';
  if (seconds < 3600) return `in ${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400) return `in ${Math.round(seconds / 3600)} hours`;
  return `in ${Math.round(seconds / 86_400)} days`;
}

export function titleCase(value) {
  if (!value) return '';
  return String(value)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

const DATA_CLASS_LABELS = {
  email: 'Email',
  phone: 'Phone',
  address: 'Address',
  name: 'Name',
  credentials: 'Credentials',
  financial: 'Financial',
  dob: 'Date of birth',
  username: 'Username',
  ip: 'IP address',
  unknown: 'Unclassified',
};

export function dataClassLabel(value) {
  return DATA_CLASS_LABELS[value] || titleCase(value);
}

export function severityTone(severity) {
  switch (severity) {
    case 'critical':
      return 'danger';
    case 'high':
      return 'warning';
    case 'medium':
      return 'gold';
    case 'low':
      return 'success';
    default:
      return 'neutral';
  }
}

export function matchLabel(status) {
  switch (status) {
    case 'exact':
      return 'Exact provider match';
    case 'exact-demo':
      return 'Exact synthetic match';
    case 'possible':
      return 'Possible match';
    case 'not_checked':
      return 'Not checked';
    default:
      return titleCase(status || 'unknown');
  }
}

export function statusTone(status) {
  if (['active', 'verified', 'demo_verified', 'completed', 'verified_removed', 'success'].includes(status)) return 'success';
  if (['queued', 'running', 'partial', 'provider_reported_removed', 'approved', 'submitted', 'acknowledged'].includes(status)) return 'gold';
  if (['failed', 'critical', 'rejected', 'paused', 'blocked'].includes(status)) return 'danger';
  if (['pending', 'draft', 'not_observed', 'verification_unavailable'].includes(status)) return 'warning';
  return 'neutral';
}

export function greeting(date = new Date()) {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
