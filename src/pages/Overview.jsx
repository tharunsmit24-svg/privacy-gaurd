import { useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Clock3,
  FileCheck2,
  Fingerprint,
  Plus,
  ScanSearch,
  ShieldAlert,
} from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDateTime, greeting, timeAgo, timeUntil } from '../lib/format.js';
import { useAuth } from '../auth.jsx';
import {
  Badge,
  Button,
  Callout,
  DataClasses,
  EmptyState,
  ErrorNotice,
  Panel,
  SeverityBadge,
  Spinner,
  StatCard,
  StatusBadge,
} from '../components/ui.jsx';

export default function Overview({ navigate, refreshKey }) {
  const { user } = useAuth();
  const { data, loading, error, reload } = useAsync(() => api('/dashboard'), [refreshKey]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  async function createDemo() {
    setBusy(true);
    setActionError(null);
    try {
      await api('/identities/demo', { method: 'POST', body: { type: 'email' } });
      notifyChange();
      reload();
      navigate('identities');
    } catch (requestError) {
      setActionError(requestError);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <Spinner label="Loading your workspace" />;
  if (error) return <ErrorNotice error={error} onRetry={reload} />;
  if (!data) return null;

  const { counts, lastScan, priorityFindings, recentScans, nextMonitorRunAt, monitoringEnabled } = data;
  const hasVerifiedIdentity = counts.verifiedIdentities > 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">YOUR WORKSPACE</span>
          <h1>{greeting()}, {user?.email?.split('@')[0] || 'there'}.</h1>
          <p className="page-lead">
            {hasVerifiedIdentity
              ? 'Review what was found, understand the limits of the check, and take the next protective step.'
              : 'Start with a synthetic identity to see the full workflow without sending any real data anywhere.'}
          </p>
        </div>
        <div className="page-actions">
          <Button onClick={() => navigate('scanner')} disabled={!hasVerifiedIdentity}>
            <ScanSearch size={17} aria-hidden="true" />
            Scan an identity
          </Button>
        </div>
      </header>

      {actionError ? <ErrorNotice error={actionError} /> : null}

      {!hasVerifiedIdentity ? (
        <Panel className="onboarding">
          <div className="onboarding-grid">
            <div>
              <Badge tone="gold">Recommended first step</Badge>
              <h2>Create a demo identity</h2>
              <p>
                PrivacyGuard creates a fictional email address and two synthetic records that belong only to your
                account. A scan then runs through the same consent, scoring and remediation code as a live check, with
                no external network request.
              </p>
              <div className="inline-actions">
                <Button onClick={createDemo} loading={busy}>
                  <Plus size={16} aria-hidden="true" /> Create demo identity
                </Button>
                <Button variant="secondary" onClick={() => navigate('identities')}>
                  Add a real identity instead
                </Button>
              </div>
              <p className="hint">
                A real email identity needs a verification code. Phone verification stays unavailable until an SMS
                provider is configured — the app says so rather than pretending.
              </p>
            </div>
            <div className="onboarding-steps" aria-label="How the workflow runs">
              {[
                ['1', 'Verify an identity you own'],
                ['2', 'Give explicit, per-provider consent'],
                ['3', 'Review verified findings and their limits'],
                ['4', 'Approve a removal and verify the outcome'],
              ].map(([number, text]) => (
                <div className="step" key={number}>
                  <span>{number}</span>
                  <p>{text}</p>
                </div>
              ))}
            </div>
          </div>
        </Panel>
      ) : null}

      <div className="stat-grid">
        <StatCard label="Open findings" value={counts.openFindings} note="Observed in the latest check" icon={ShieldAlert} />
        <StatCard
          label="High or critical"
          value={counts.highCritical}
          note="Prioritised below"
          icon={Fingerprint}
          accent={counts.highCritical ? 'danger' : undefined}
        />
        <StatCard label="Verified removals" value={counts.verifiedRemovals} note="Confirmed at the demo source" icon={FileCheck2} />
        <StatCard label="Monitored identities" value={counts.monitoredIdentities} note={nextMonitorRunAt ? `Next ${timeUntil(nextMonitorRunAt)}` : 'No schedule active'} icon={Activity} />
      </div>

      <div className="overview-grid">
        <div className="stack">
          <Panel
            title="Priority findings"
            description="Ordered by deterministic severity, not by an opaque privacy score."
            action={
              <Button variant="ghost" size="sm" onClick={() => navigate('findings')}>
                View all <ArrowRight size={15} />
              </Button>
            }
          >
            {priorityFindings.length === 0 ? (
              <EmptyState
                icon={CheckCircle2}
                title="No high-priority findings"
                action={
                  <Button variant="secondary" size="sm" onClick={() => navigate('scanner')}>
                    Run a check
                  </Button>
                }
              >
                Nothing high or critical is currently observed. This is not proof that no copy exists elsewhere.
              </EmptyState>
            ) : (
              <ul className="finding-list">
                {priorityFindings.map((finding) => (
                  <li key={finding.id}>
                    <button type="button" className="finding-row" onClick={() => navigate('findings', { id: finding.id })}>
                      <SeverityBadge severity={finding.severity} score={finding.riskScore} />
                      <span className="finding-main">
                        <strong>{finding.sourceLabel}</strong>
                        <small>
                          {finding.identityMasked} · {finding.providerName} · last seen {timeAgo(finding.lastSeenAt)}
                        </small>
                      </span>
                      <DataClasses values={finding.dataClasses} />
                      <ArrowRight size={16} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel
            title="Recent activity"
            description="Scan history is persisted server-side, so a refresh does not erase it."
          >
            {recentScans.length === 0 ? (
              <EmptyState icon={Clock3} title="No scans yet">
                Create or verify an identity, then run a check.
              </EmptyState>
            ) : (
              <ul className="activity-list">
                {recentScans.map((scan) => (
                  <li key={scan.id}>
                    <StatusBadge status={scan.status} />
                    <div>
                      <strong>{scan.trigger === 'monitoring' ? 'Scheduled check' : 'Manual check'}</strong>
                      <small>
                        {formatDateTime(scan.createdAt)} · {scan.count} finding{scan.count === 1 ? '' : 's'} ·{' '}
                        {scan.mode === 'demo' ? 'synthetic source' : 'live provider'}
                      </small>
                    </div>
                    <span className="muted mono">{scan.providers.map((provider) => provider.provider).join(', ') || '—'}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <aside className="stack">
          <Panel title="Latest check">
            {lastScan ? (
              <div className="stack-sm">
                <div className="row-between">
                  <StatusBadge status={lastScan.status} />
                  <span className="muted small">{formatDateTime(lastScan.completedAt || lastScan.createdAt)}</span>
                </div>
                <p className="body-text">
                  {lastScan.status === 'completed'
                    ? `All selected providers responded. ${lastScan.count} record${lastScan.count === 1 ? '' : 's'} observed.`
                    : lastScan.status === 'partial'
                      ? 'Only part of the check completed. Missing providers are not evidence of safety.'
                      : lastScan.status === 'failed'
                        ? 'No provider completed. No conclusion about exposure can be drawn.'
                        : 'The check is queued or running.'}
                </p>
                <ul className="provider-list">
                  {lastScan.providers.map((provider) => (
                    <li key={provider.provider}>
                      <span>{provider.name}</span>
                      <StatusBadge status={provider.status} />
                    </li>
                  ))}
                </ul>
                {lastScan.coverageNote ? <p className="hint">{lastScan.coverageNote}</p> : null}
                <Button variant="secondary" size="sm" onClick={() => navigate('scanner')}>
                  Open scanner
                </Button>
              </div>
            ) : (
              <p className="body-text">No check has run yet. The scanner shows provider coverage before anything starts.</p>
            )}
          </Panel>

          <Panel title="Monitoring">
            <div className="stack-sm">
              <p className="body-text">
                {monitoringEnabled
                  ? counts.monitoredIdentities
                    ? `${counts.monitoredIdentities} identity${counts.monitoredIdentities === 1 ? '' : 'ies'} opted in. Next check ${timeUntil(nextMonitorRunAt)}.`
                    : 'Monitoring is available but no identity has opted in.'
                  : 'Recurring monitoring is disabled by configuration.'}
              </p>
              <p className="hint">
                A schedule only runs while the worker process is online. The Monitoring page shows the last successful
                check and any pause reason instead of claiming 24/7 coverage.
              </p>
              <Button variant="secondary" size="sm" onClick={() => navigate('monitoring')}>
                Manage monitoring
              </Button>
            </div>
          </Panel>

          <Callout tone="info" title="What this workspace can and cannot do">
            <ul className="tight-list">
              <li>Deletion is only offered for the app-owned synthetic source.</li>
              <li>No direct dark web crawling, stolen datasets or contact with criminals.</li>
              <li>A breach record is historical evidence, not proof of current publication.</li>
            </ul>
          </Callout>
        </aside>
      </div>
    </div>
  );
}
