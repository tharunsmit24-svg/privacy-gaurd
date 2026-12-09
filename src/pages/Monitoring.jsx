import { useState } from 'react';
import { Activity, CalendarClock, Mail, Play, ShieldCheck } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDateTime, timeUntil } from '../lib/format.js';
import { useAuth } from '../auth.jsx';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorNotice,
  Panel,
  Select,
  Spinner,
  StatusBadge,
  Toggle,
} from '../components/ui.jsx';

const REASONS = {
  CONSENT_REVOKED: 'Consent was revoked, so the schedule stopped.',
  IDENTITY_UNAVAILABLE: 'The identity was removed or is no longer verified.',
  USER_PAUSED: 'Paused by you.',
  PROVIDER_NOT_CONFIGURED: 'The provider is not configured, so no live check can run.',
  NO_PROVIDER_FOR_IDENTITY: 'No provider supports this identity type.',
  IDENTITY_NOT_VERIFIED: 'The identity is not verified.',
  SCAN_IN_PROGRESS: 'A check was already running when the schedule fired.',
};

export default function Monitoring({ navigate, refreshKey }) {
  const { user, refresh } = useAuth();
  const { data, loading, error, reload } = useAsync(() => api('/monitoring'), [refreshKey]);
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState(null);
  const [notice, setNotice] = useState('');

  const items = data?.items || [];

  async function run(label, task, message) {
    setBusy(label);
    setActionError(null);
    setNotice('');
    try {
      await task();
      if (message) setNotice(message);
      notifyChange();
      reload();
    } catch (requestError) {
      setActionError(requestError);
    } finally {
      setBusy('');
    }
  }

  async function toggle(item, enabled) {
    await run(
      `toggle-${item.identityId}`,
      () =>
        api(`/monitoring/${item.identityId}`, {
          method: 'PUT',
          body: { enabled, intervalHours: item.intervalHours || 24 },
        }),
      enabled ? 'Monitoring enabled. The next check is scheduled.' : 'Monitoring paused. No new checks will be queued.',
    );
  }

  async function changeInterval(item, intervalHours) {
    await run(
      `interval-${item.identityId}`,
      () => api(`/monitoring/${item.identityId}`, { method: 'PUT', body: { enabled: true, intervalHours } }),
      `Schedule updated to every ${intervalHours} hours.`,
    );
  }

  async function checkNow(item) {
    await run(
      `check-${item.identityId}`,
      () => api(`/monitoring/${item.identityId}/check`, { method: 'POST' }),
      'Check queued. Open the scanner to watch its stored state.',
    );
  }

  async function toggleEmail(enabled) {
    await run(
      'email',
      () => api('/settings', { method: 'PATCH', body: { emailNotifications: enabled } }),
      enabled ? 'Email alerts enabled.' : 'Email alerts disabled.',
    );
    await refresh();
  }

  if (loading && !data) return <Spinner label="Loading monitoring" />;
  if (error) return <ErrorNotice error={error} onRetry={reload} />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">MONITORING</span>
          <h1>Recurring checks you can actually inspect.</h1>
          <p className="page-lead">
            Monitoring is opt-in per verified identity. Each schedule shows the last successful check, the next planned
            check and why it paused — never a generic “active” badge.
          </p>
        </div>
      </header>

      {actionError ? <ErrorNotice error={actionError} /> : null}
      {notice ? <Callout tone="success">{notice}</Callout> : null}

      {items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Activity}
            title="No verified identity to monitor"
            action={
              <Button onClick={() => navigate('identities')}>
                Add or verify an identity
              </Button>
            }
          >
            Monitoring needs an identity you have verified. Demo identities can be monitored so the scheduler and alert
            path can be demonstrated locally.
          </EmptyState>
        </Panel>
      ) : (
        <div className="monitor-grid">
          {items.map((item) => (
            <Panel
              key={item.identityId}
              title={item.identity?.maskedValue || 'Identity'}
              description={`${item.identity?.type === 'phone' ? 'Phone' : 'Email'} · ${item.identity?.demo ? 'synthetic demo' : 'verified'}`}
              action={<StatusBadge status={item.enabled ? 'active' : item.status || 'paused'} />}
            >
              <div className="stack-sm">
                <Toggle
                  checked={item.enabled}
                  onChange={(value) => toggle(item, value)}
                  label="Recurring checks"
                  description="A schedule only runs while the worker process is online."
                  disabled={busy === `toggle-${item.identityId}`}
                />

                <div className="inline-fields">
                  <label className="field-inline">
                    <span>Cadence</span>
                    <Select
                      value={String(item.intervalHours || 24)}
                      onChange={(event) => changeInterval(item, Number(event.target.value))}
                      disabled={!item.enabled || busy === `interval-${item.identityId}`}
                    >
                      <option value="24">Every 24 hours</option>
                      <option value="48">Every 48 hours</option>
                      <option value="72">Every 3 days</option>
                      <option value="168">Every 7 days</option>
                    </Select>
                  </label>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => checkNow(item)}
                    loading={busy === `check-${item.identityId}`}
                    disabled={!item.enabled}
                  >
                    <Play size={15} /> Check now
                  </Button>
                </div>

                <dl className="detail-list compact">
                  <div><dt>Last successful check</dt><dd>{item.lastSuccessAt ? formatDateTime(item.lastSuccessAt) : 'Never'}</dd></div>
                  <div><dt>Next planned check</dt><dd>{item.nextRunAt ? `${formatDateTime(item.nextRunAt)} (${timeUntil(item.nextRunAt)})` : 'Not scheduled'}</dd></div>
                  <div><dt>Provider scope</dt><dd>{item.providerScope === 'all' ? 'All configured providers' : item.providerScope}</dd></div>
                </dl>

                {item.pausedReason ? (
                  <Callout tone={item.pausedReason === 'CONSENT_REVOKED' ? 'warning' : 'info'}>
                    {REASONS[item.pausedReason] || item.pausedReason.replaceAll('_', ' ').toLowerCase()}
                  </Callout>
                ) : null}

                {!data.workerConfigured ? (
                  <Callout tone="warning" title="Scheduling is disabled by configuration">
                    Set MONITORING_ENABLED=true and keep a worker running to process due schedules.
                  </Callout>
                ) : null}
              </div>
            </Panel>
          ))}
        </div>
      )}

      <div className="monitor-grid secondary">
        <Panel title="Alert delivery">
          <div className="stack-sm">
            <Toggle
              checked={Boolean(user?.settings?.emailNotifications)}
              onChange={toggleEmail}
              label="Email alerts"
              description={
                user?.delivery?.smtpConfigured
                  ? 'Subject and body never contain leaked values. The link opens the authenticated dashboard.'
                  : 'SMTP is not configured, so email alerts cannot be delivered. In-app notifications still work.'
              }
              disabled={!user?.delivery?.smtpConfigured || !user?.emailVerified || busy === 'email'}
            />
            {!user?.emailVerified ? (
              <p className="hint">
                <ShieldCheck size={14} /> Verify your account email in Settings before enabling email alerts.
              </p>
            ) : null}
            <p className="hint">
              <Mail size={14} /> In-app alerts are stored in the notification inbox. Delivery is not claimed unless a
              provider confirmed it.
            </p>
          </div>
        </Panel>

        <Panel title="How scheduling behaves">
          <ul className="tight-list">
            <li><CalendarClock size={14} /> Due schedules are claimed atomically, so two workers do not run the same check.</li>
            <li>Consent and identity status are rechecked before every outbound provider call.</li>
            <li>A restart preserves queued work through stored jobs and leases.</li>
            <li>Revoking consent immediately pauses the schedule.</li>
          </ul>
        </Panel>
      </div>
    </div>
  );
}
