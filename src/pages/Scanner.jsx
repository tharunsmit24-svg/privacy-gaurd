import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Clock3, Info, Play, RefreshCw, ScanSearch, ShieldCheck } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDateTime, timeAgo } from '../lib/format.js';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorNotice,
  Panel,
  Spinner,
  StatusBadge,
} from '../components/ui.jsx';

const TERMINAL = new Set(['completed', 'partial', 'failed', 'cancelled']);

export default function Scanner({ navigate, refreshKey }) {
  const identitiesResource = useAsync(() => api('/identities'), [refreshKey]);
  const providersResource = useAsync(() => api('/providers'), [refreshKey]);
  const scansResource = useAsync(() => api('/scans?limit=8'), [refreshKey]);
  const [identityId, setIdentityId] = useState('');
  const [selectedProviders, setSelectedProviders] = useState([]);
  const [consent, setConsent] = useState(false);
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [waitedLong, setWaitedLong] = useState(false);
  const pollRef = useRef(null);

  const identities = identitiesResource.data?.items || [];
  const providers = providersResource.data?.items || [];
  const scanIdentity = identities.find((identity) => identity.id === identityId) || null;
  const eligibleIdentities = identities.filter((identity) =>
    ['verified', 'demo_verified'].includes(identity.verificationStatus),
  );

  const availableProviders = useMemo(() => {
    if (!scanIdentity) return [];
    return providers.filter((provider) => {
      if (!provider.types.includes(scanIdentity.type)) return false;
      if (scanIdentity.mode === 'demo') return provider.id === 'demo-source';
      return provider.mode === 'live' && provider.configured;
    });
  }, [providers, scanIdentity]);

  useEffect(() => {
    if (!identityId && eligibleIdentities.length) setIdentityId(eligibleIdentities[0].id);
  }, [eligibleIdentities, identityId]);

  useEffect(() => {
    setSelectedProviders(availableProviders.map((provider) => provider.id));
  }, [identityId, availableProviders.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!scan || TERMINAL.has(scan.status)) return undefined;
    let attempts = 0;
    const timer = setInterval(async () => {
      attempts += 1;
      if (attempts > 20) setWaitedLong(true);
      try {
        const data = await api(`/scans/${scan.id}`);
        setScan(data.scan);
        if (TERMINAL.has(data.scan.status)) {
          clearInterval(timer);
          notifyChange();
          scansResource.reload();
        }
      } catch {
        clearInterval(timer);
      }
    }, 1500);
    pollRef.current = timer;
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan?.id, scan?.status]);

  function toggleProvider(id) {
    setSelectedProviders((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  }

  async function startScan() {
    if (!scanIdentity || !selectedProviders.length || !consent) return;
    setBusy(true);
    setError(null);
    setNotice('');
    setWaitedLong(false);
    try {
      for (const providerId of selectedProviders) {
        await api('/consents', {
          method: 'POST',
          body: { identityId: scanIdentity.id, purpose: 'manual_scan', providerScope: providerId },
        });
      }
      const data = await api('/scans', {
        method: 'POST',
        headers: { 'idempotency-key': `ui-${scanIdentity.id}-${Date.now()}` },
        body: { identityId: scanIdentity.id, providerIds: selectedProviders },
      });
      setScan(data.scan);
      setConsent(false);
      notifyChange();
      scansResource.reload();
    } catch (requestError) {
      setError(requestError);
    } finally {
      setBusy(false);
    }
  }

  if (identitiesResource.loading && !identitiesResource.data) return <Spinner label="Preparing the scanner" />;
  if (identitiesResource.error) return <ErrorNotice error={identitiesResource.error} onRetry={identitiesResource.reload} />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">EXPOSURE SCANNER</span>
          <h1>Check only what you have verified and consented to.</h1>
          <p className="page-lead">
            Every run creates a durable job, records which provider responded and stores only redacted finding metadata.
          </p>
        </div>
      </header>

      {error ? <ErrorNotice error={error} /> : null}
      {notice ? <Callout tone="success">{notice}</Callout> : null}

      {eligibleIdentities.length === 0 ? (
        <Panel>
          <EmptyState
            icon={ShieldCheck}
            title="No verified identity"
            action={
              <Button onClick={() => navigate('identities')}>
                Go to identities <ArrowRight size={16} />
              </Button>
            }
          >
            Verify an email address you own, or create a synthetic demo identity. Pending phone numbers cannot be scanned.
          </EmptyState>
        </Panel>
      ) : (
        <div className="scanner-layout">
          <div className="stack">
            <Panel title="1. Choose an identity" description="Only identities owned by this account are listed.">
              <div className="choice-grid" role="radiogroup" aria-label="Identity to scan">
                {eligibleIdentities.map((identity) => (
                  <button
                    type="button"
                    key={identity.id}
                    role="radio"
                    aria-checked={identityId === identity.id}
                    className={`choice-card${identityId === identity.id ? ' selected' : ''}`}
                    onClick={() => setIdentityId(identity.id)}
                  >
                    <span className="choice-title">{identity.maskedValue}</span>
                    <span className="choice-meta">
                      {identity.type === 'email' ? 'Email' : 'Phone'} · {identity.demo ? 'synthetic demo' : 'verified'}
                    </span>
                    {identityId === identity.id ? <Badge tone="gold">Selected</Badge> : null}
                  </button>
                ))}
              </div>
            </Panel>

            <Panel title="2. Review provider coverage" description="Providers advertise supported types and whether they are configured.">
              {availableProviders.length === 0 ? (
                <Callout tone="warning" title="No provider is available for this identity">
                  {scanIdentity?.mode === 'demo'
                    ? 'The synthetic source supports demo email and phone identities.'
                    : 'Live email checking requires a configured HIBP subscription and LIVE_SCAN_ENABLED=true. Until then, PrivacyGuard will not claim a live check.'}
                </Callout>
              ) : (
                <ul className="provider-options">
                  {availableProviders.map((provider) => {
                    const selected = selectedProviders.includes(provider.id);
                    return (
                      <li key={provider.id} className={selected ? 'selected' : ''}>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleProvider(provider.id)}
                          />
                          <span>
                            <strong>{provider.name}</strong>
                            <span className="provider-meta">
                              <Badge tone={provider.mode === 'demo' ? 'gold' : 'neutral'}>
                                {provider.mode === 'demo' ? 'Synthetic source' : 'Live provider'}
                              </Badge>
                              <span>{provider.types.join(' · ')}</span>
                              {!provider.configured ? <Badge tone="warning">Not configured</Badge> : null}
                            </span>
                            <small>{provider.coverageNote}</small>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            <Panel title="3. Consent and start">
              <div className="consent-box">
                <label className="consent-check">
                  <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                  <span>
                    I consent to PrivacyGuard checking{' '}
                    <strong>{scanIdentity?.maskedValue || 'the selected identity'}</strong> against{' '}
                    <strong>{selectedProviders.map((id) => providers.find((provider) => provider.id === id)?.name).filter(Boolean).join(', ') || 'the selected providers'}</strong>.
                    I understand that the synthetic source stays local, a live provider would receive the identifier,
                    and a negative result is not a guarantee of privacy.
                  </span>
                </label>
                <div className="inline-actions">
                  <Button
                    onClick={startScan}
                    loading={busy}
                    disabled={!consent || !selectedProviders.length || !scanIdentity || scan?.status === 'queued' || scan?.status === 'running'}
                  >
                    <Play size={16} /> Start check
                  </Button>
                  <Button variant="ghost" onClick={() => navigate('settings')}>
                    Review consent records
                  </Button>
                </div>
              </div>
            </Panel>

            {scan ? (
              <Panel
                title="Check result"
                action={
                  <Button variant="ghost" size="sm" onClick={() => setScan(null)}>
                    <RefreshCw size={15} /> Clear
                  </Button>
                }
              >
                <div className="scan-result">
                  <div className="row-between">
                    <StatusBadge status={scan.status} />
                    <span className="muted small">{formatDateTime(scan.completedAt || scan.createdAt)}</span>
                  </div>
                  <p className="body-text">
                    {scan.status === 'queued' || scan.status === 'running'
                      ? 'The job is queued and will run in the worker. This page polls the stored state rather than showing a fake percentage.'
                      : scan.status === 'completed'
                        ? scan.count === 0
                          ? 'No matching exposure found in the sources checked on this run. That does not prove no copy exists elsewhere.'
                          : `${scan.count} record${scan.count === 1 ? '' : 's'} observed. Review the findings and their match confidence.`
                        : scan.status === 'partial'
                          ? 'Some providers failed. Missing results are not evidence of safety.'
                          : scan.status === 'failed'
                            ? 'No provider completed, so no conclusion about exposure can be drawn.'
                            : 'The check was cancelled.'}
                  </p>
                  {waitedLong && (scan.status === 'queued' || scan.status === 'running') ? (
                    <Callout tone="warning" title="The worker has not picked this job up">
                      Start it with <code>npm run worker</code>, or run the API with <code>INLINE_WORKER=true</code>. The
                      job is stored and will run when a worker is available.
                    </Callout>
                  ) : null}
                  <ul className="provider-results">
                    {scan.providers.map((provider) => (
                      <li key={provider.provider}>
                        <div>
                          <strong>{provider.name}</strong>
                          <small>{provider.coverageNote}</small>
                        </div>
                        <StatusBadge status={provider.status} />
                        <span className="mono">{provider.count}</span>
                      </li>
                    ))}
                  </ul>
                  {scan.coverageNote ? <p className="hint">{scan.coverageNote}</p> : null}
                  <div className="inline-actions">
                    <Button size="sm" onClick={() => navigate('findings')}>
                      Review findings <ArrowRight size={15} />
                    </Button>
                    {scan.trigger === 'monitoring' ? <Badge tone="neutral">Scheduled check</Badge> : null}
                  </div>
                </div>
              </Panel>
            ) : null}
          </div>

          <aside className="stack">
            <Panel title="Recent checks">
              {scansResource.data?.items?.length ? (
                <ul className="activity-list compact">
                  {scansResource.data.items.map((entry) => (
                    <li key={entry.id}>
                      <StatusBadge status={entry.status} />
                      <div>
                        <strong>{entry.trigger === 'monitoring' ? 'Scheduled' : 'Manual'} check</strong>
                        <small>
                          {timeAgo(entry.createdAt)} · {entry.count} found
                        </small>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="body-text">No checks yet.</p>
              )}
            </Panel>

            <Callout tone="info" title="Coverage is not a guarantee">
              <p>
                A completed check means the selected providers responded. It does not mean the whole internet was
                searched, that a record was deleted, or that an account is safe.
              </p>
              <p className="small">
                <Info size={14} /> The demo provider never touches the network.
              </p>
            </Callout>
          </aside>
        </div>
      )}
    </div>
  );
}
