import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, FileText, Filter, Search, ShieldAlert, Sparkles } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { dataClassLabel, formatDate, matchLabel, timeAgo } from '../lib/format.js';
import {
  Badge,
  Button,
  Callout,
  CheckList,
  DataClasses,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Panel,
  Select,
  SeverityBadge,
  Spinner,
  StatusBadge,
} from '../components/ui.jsx';

const SEVERITIES = ['', 'critical', 'high', 'medium', 'low', 'unassessed'];

export default function Findings({ navigate, refreshKey, focusId }) {
  const { data, loading, error, reload } = useAsync(() => api('/findings'), [refreshKey]);
  const [severity, setSeverity] = useState('');
  const [identityId, setIdentityId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(focusId || '');
  const [guidance, setGuidance] = useState(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [removalError, setRemovalError] = useState(null);
  const [removalBusy, setRemovalBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState('');

  const items = data?.items || [];
  const identities = useMemo(() => {
    const seen = new Map();
    for (const finding of items) seen.set(finding.identityId, finding.identityMasked);
    return [...seen.entries()].map(([id, masked]) => ({ id, masked }));
  }, [items]);

  useEffect(() => {
    if (focusId) setSelectedId(focusId);
  }, [focusId]);

  const filtered = useMemo(
    () =>
      items.filter((finding) => {
        if (severity && finding.severity !== severity) return false;
        if (identityId && finding.identityId !== identityId) return false;
        if (status && finding.observationStatus !== status) return false;
        if (search) {
          const haystack = `${finding.sourceLabel} ${finding.maskedValue} ${finding.providerName} ${finding.dataClasses.join(' ')}`.toLowerCase();
          if (!haystack.includes(search.toLowerCase())) return false;
        }
        return true;
      }),
    [items, severity, identityId, status, search],
  );

  const selected = items.find((finding) => finding.id === selectedId) || null;

  async function explain(finding) {
    setExplainBusy(true);
    setGuidance(null);
    try {
      const result = await api(`/findings/${finding.id}/explain`, {
        method: 'POST',
        body: { question: 'Explain this exposure and what I should do first.' },
      });
      setGuidance(result.guidance);
    } catch (requestError) {
      setGuidance({ error: requestError.message, code: requestError.code });
    } finally {
      setExplainBusy(false);
    }
  }

  async function toggleAction(actionId, done) {
    if (!selected) return;
    setActionBusy(actionId);
    try {
      await api(`/findings/${selected.id}/actions/${actionId}`, { method: 'PATCH', body: { done } });
      await reload();
    } finally {
      setActionBusy('');
    }
  }

  async function createRemoval(finding) {
    setRemovalBusy(true);
    setRemovalError(null);
    try {
      const result = await api('/removals', { method: 'POST', body: { findingId: finding.id } });
      notifyChange();
      navigate('removals', { id: result.removal.id });
    } catch (requestError) {
      setRemovalError(requestError);
    } finally {
      setRemovalBusy(false);
    }
  }

  if (loading && !data) return <Spinner label="Loading findings" />;
  if (error) return <ErrorNotice error={error} onRetry={reload} />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">EXPOSED INFORMATION</span>
          <h1>Findings, with their confidence and limits attached.</h1>
          <p className="page-lead">
            Severity estimates harm potential. Match confidence says how strongly the record is tied to your verified
            identity. They are deliberately separate.
          </p>
        </div>
      </header>

      {items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={ShieldAlert}
            title="No findings stored"
            action={
              <Button onClick={() => navigate('scanner')}>
                Run a check <ArrowRight size={16} />
              </Button>
            }
          >
            Run a check against a verified or demo identity. Results appear here even after a refresh.
          </EmptyState>
        </Panel>
      ) : (
        <>
          <div className="filter-bar">
            <div className="filter-search">
              <Search size={16} aria-hidden="true" />
              <Input
                aria-label="Search your findings"
                placeholder="Search source, masked identity or category"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="filter-select">
              <Filter size={15} aria-hidden="true" />
              <Select aria-label="Filter by severity" value={severity} onChange={(event) => setSeverity(event.target.value)}>
                {SEVERITIES.map((value) => (
                  <option key={value || 'all'} value={value}>
                    {value ? value[0].toUpperCase() + value.slice(1) : 'All severities'}
                  </option>
                ))}
              </Select>
            </div>
            <Select aria-label="Filter by identity" value={identityId} onChange={(event) => setIdentityId(event.target.value)}>
              <option value="">All identities</option>
              {identities.map((identity) => (
                <option key={identity.id} value={identity.id}>
                  {identity.masked}
                </option>
              ))}
            </Select>
            <Select aria-label="Filter by observation status" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">Any observation</option>
              <option value="observed">Observed in latest check</option>
              <option value="not_observed">Not observed in latest check</option>
            </Select>
            <span className="filter-count">{filtered.length} shown</span>
          </div>

          <div className="findings-layout">
            <Panel className="findings-table-panel" title="All findings">
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Severity</th>
                      <th>Source</th>
                      <th>Identity</th>
                      <th>Data</th>
                      <th>Match</th>
                      <th>Last seen</th>
                      <th aria-label="Open" />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((finding) => (
                      <tr
                        key={finding.id}
                        className={selectedId === finding.id ? 'selected' : ''}
                        onClick={() => {
                          setSelectedId(finding.id);
                          setGuidance(null);
                          setRemovalError(null);
                        }}
                      >
                        <td><SeverityBadge severity={finding.severity} score={finding.riskScore} /></td>
                        <td>
                          <strong>{finding.sourceLabel}</strong>
                          <small>{finding.providerName}</small>
                        </td>
                        <td className="mono">{finding.identityMasked}</td>
                        <td><DataClasses values={finding.dataClasses} /></td>
                        <td>
                          <Badge tone="neutral">{matchLabel(finding.matchStatus)}</Badge>
                          <StatusBadge status={finding.observationStatus} />
                        </td>
                        <td className="nowrap">{timeAgo(finding.lastSeenAt)}</td>
                        <td>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedId(finding.id);
                            }}
                          >
                            Review
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filtered.length === 0 ? <p className="body-text">No finding matches these filters.</p> : null}
            </Panel>

            <aside className="stack finding-detail">
              {!selected ? (
                <Panel title="Finding detail">
                  <p className="body-text">Select a finding to see its evidence, rationale and next steps.</p>
                </Panel>
              ) : (
                <>
                  <Panel
                    title={selected.sourceLabel}
                    description={`${selected.providerName} · ${selected.mode === 'demo' ? 'synthetic demo source' : 'live provider'}`}
                    action={<SeverityBadge severity={selected.severity} score={selected.riskScore} />}
                  >
                    <div className="stack-sm">
                      <dl className="detail-list">
                        <div><dt>Masked identity</dt><dd className="mono">{selected.identityMasked}</dd></div>
                        <div><dt>Data categories</dt><dd>{selected.dataClasses.map(dataClassLabel).join(', ')}</dd></div>
                        <div><dt>Match confidence</dt><dd>{matchLabel(selected.matchStatus)}</dd></div>
                        <div><dt>Match method</dt><dd>{selected.matchMethod}</dd></div>
                        <div><dt>Source reliability</dt><dd>{selected.sourceReliability}</dd></div>
                        <div><dt>Breach date</dt><dd>{formatDate(selected.breachDate)}</dd></div>
                        <div><dt>First seen</dt><dd>{formatDate(selected.firstSeenAt)}</dd></div>
                        <div><dt>Latest observation</dt><dd><StatusBadge status={selected.observationStatus} /></dd></div>
                        <div><dt>Risk policy</dt><dd className="mono">{selected.policyVersion}</dd></div>
                      </dl>

                      <div>
                        <h3 className="subhead">Why this severity</h3>
                        <ul className="tight-list">
                          {selected.severityRationale.map((reason) => (
                            <li key={reason.code}>{reason.text}</li>
                          ))}
                        </ul>
                      </div>

                      {selected.coverageNote ? <p className="hint">{selected.coverageNote}</p> : null}

                      <div className="inline-actions">
                        <Button size="sm" variant="secondary" onClick={() => explain(selected)} loading={explainBusy}>
                          <Sparkles size={15} /> Explain this finding
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => createRemoval(selected)}
                          loading={removalBusy}
                        >
                          <FileText size={15} /> {selected.removalEligible ? 'Create removal request' : 'Check removal options'}
                        </Button>
                      </div>
                      <p className="hint">{selected.removalNote}</p>
                      {removalError ? (
                        <Callout tone="warning" title="This source cannot be removed automatically">
                          <p>{removalError.message}</p>
                          {removalError.details?.guidance?.steps ? (
                            <ol className="tight-list numbered">
                              {removalError.details.guidance.steps.map((step) => (
                                <li key={step}>{step}</li>
                              ))}
                            </ol>
                          ) : null}
                          {removalError.details?.guidance?.reportUrl ? (
                            <a href={removalError.details.guidance.reportUrl} target="_blank" rel="noreferrer noopener">
                              Open cybercrime.gov.in
                            </a>
                          ) : null}
                        </Callout>
                      ) : null}

                      {guidance ? (
                        <div className="guidance-block">
                          {guidance.error ? (
                            <ErrorNotice error={{ message: guidance.error, code: guidance.code }} />
                          ) : (
                            <>
                              <div className="row-between">
                                <h3 className="subhead">Guidance</h3>
                                <Badge tone={guidance.mode === 'ai' ? 'gold' : 'neutral'}>
                                  {guidance.mode === 'ai' ? 'AI-generated guidance' : 'Standard guidance'}
                                </Badge>
                              </div>
                              <p className="body-text">{guidance.summary}</p>
                              <p className="body-text">{guidance.whyItMatters}</p>
                              <p className="hint">{guidance.severityExplanation}</p>
                              {guidance.reason ? (
                                <p className="hint">AI was not used for this answer: {guidance.reason.replaceAll('_', ' ').toLowerCase()}.</p>
                              ) : null}
                              <ul className="tight-list">
                                {guidance.actions.map((action) => (
                                  <li key={action.id}><strong>{action.title}</strong> — {action.description || action.detail}</li>
                                ))}
                              </ul>
                              <div>
                                <h4 className="subhead small">Limitations</h4>
                                <ul className="tight-list muted">
                                  {guidance.limitations.map((limitation) => (
                                    <li key={limitation}>{limitation}</li>
                                  ))}
                                </ul>
                              </div>
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  </Panel>

                  <Panel title="Protective actions" description="Marking an action done is your own record, not an independent verification.">
                    <CheckList
                      actions={selected.actions}
                      completed={selected.completedActions}
                      disabled={Boolean(actionBusy)}
                      onToggle={toggleAction}
                    />
                  </Panel>
                </>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
