import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, FileCheck2, FileText, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDateTime, timeAgo } from '../lib/format.js';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Panel,
  Spinner,
  StatusBadge,
  Textarea,
} from '../components/ui.jsx';

const GROUPS = [
  { key: 'approval', title: 'Needs your approval', statuses: ['draft', 'approved'] },
  { key: 'progress', title: 'In progress', statuses: ['queued', 'submitted', 'acknowledged', 'provider_reported_removed'] },
  { key: 'completed', title: 'Verified removals', statuses: ['verified_removed'] },
  {
    key: 'attention',
    title: 'Needs mitigation',
    statuses: ['failed', 'verification_unavailable', 'cancelled', 'rejected', 'unsupported', 'manual_action_required'],
  },
];

const ACTIVE = new Set(['queued', 'submitted', 'acknowledged', 'provider_reported_removed']);

export default function Removals({ navigate, refreshKey, focusId }) {
  const { data, loading, error, reload } = useAsync(() => api('/removals'), [refreshKey]);
  const [selectedId, setSelectedId] = useState(focusId || '');
  const [detail, setDetail] = useState(null);
  const [detailError, setDetailError] = useState(null);
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState('');

  const items = data?.items || [];

  useEffect(() => {
    if (focusId) setSelectedId(focusId);
  }, [focusId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return undefined;
    }
    let active = true;
    setDetailError(null);
    api(`/removals/${selectedId}`)
      .then((result) => {
        if (!active) return;
        setDetail(result.removal);
        setDraftText(result.removal.draft);
      })
      .catch((requestError) => active && setDetailError(requestError));
    return () => {
      active = false;
    };
  }, [selectedId, refreshKey]);

  useEffect(() => {
    if (!detail || !ACTIVE.has(detail.status)) return undefined;
    const timer = setInterval(async () => {
      try {
        const result = await api(`/removals/${detail.id}`);
        setDetail(result.removal);
        setDraftText(result.removal.draft);
        notifyChange();
      } catch {
        clearInterval(timer);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [detail?.id, detail?.status]);

  const grouped = useMemo(() => {
    const map = Object.fromEntries(GROUPS.map((group) => [group.key, []]));
    for (const item of items) {
      const group = GROUPS.find((entry) => entry.statuses.includes(item.status));
      if (group) map[group.key].push(item);
    }
    return map;
  }, [items]);

  async function run(label, task, successMessage) {
    setBusy(label);
    setActionError(null);
    setNotice('');
    try {
      const result = await task();
      if (result?.removal) {
        setDetail(result.removal);
        setDraftText(result.removal.draft);
      }
      if (successMessage) setNotice(successMessage);
      notifyChange();
      reload();
      return result;
    } catch (requestError) {
      setActionError(requestError);
      return null;
    } finally {
      setBusy('');
    }
  }

  const draftChanged = detail && draftText !== detail.draft;

  if (loading && !data) return <Spinner label="Loading removal cases" />;
  if (error) return <ErrorNotice error={error} onRetry={reload} />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">REMOVAL CENTRE</span>
          <h1>Requests that show exactly what happened.</h1>
          <p className="page-lead">
            Only the app-owned synthetic source supports automated removal. Every other source is an escalation or
            manual process — PrivacyGuard will not pretend otherwise.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="secondary" onClick={() => navigate('findings')}>
            Choose a finding <ArrowRight size={16} />
          </Button>
        </div>
      </header>

      {items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={FileText}
            title="No removal cases"
            action={
              <Button onClick={() => navigate('findings')}>
                Review findings <ArrowRight size={16} />
              </Button>
            }
          >
            Open an eligible demo finding and create a removal request. Unsupported sources show escalation guidance
            instead of a fake submission.
          </EmptyState>
        </Panel>
      ) : (
        <div className="removals-layout">
          <div className="stack">
            {GROUPS.map((group) => (
              <Panel
                key={group.key}
                title={group.title}
                description={group.key === 'completed' ? 'Verified by rechecking the exact source record.' : undefined}
              >
                {grouped[group.key].length === 0 ? (
                  <p className="body-text muted">Nothing in this stage.</p>
                ) : (
                  <ul className="case-list">
                    {grouped[group.key].map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className={`case-row${selectedId === item.id ? ' selected' : ''}`}
                          onClick={() => {
                            setSelectedId(item.id);
                            setActionError(null);
                            setNotice('');
                          }}
                        >
                          <span className="case-icon">
                            {item.status === 'verified_removed' ? <CheckCircle2 size={18} /> : <FileCheck2 size={18} />}
                          </span>
                          <span className="case-main">
                            <strong>{item.finding?.sourceLabel || 'Finding'}</strong>
                            <small>
                              {item.finding?.maskedValue || '—'} · updated {timeAgo(item.updatedAt)}
                            </small>
                          </span>
                          <StatusBadge status={item.status} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            ))}
          </div>

          <aside className="stack">
            {detailError ? <ErrorNotice error={detailError} /> : null}
            {!detail ? (
              <Panel title="Case detail">
                <p className="body-text">Select a case to review the draft, approval and evidence.</p>
              </Panel>
            ) : (
              <>
                <Panel
                  title="Case detail"
                  description={`${detail.channelKey} · ${detail.mode === 'demo' ? 'demo source — synthetic data' : detail.mode}`}
                  action={<StatusBadge status={detail.status} />}
                >
                  <div className="stack-sm">
                    {actionError ? <ErrorNotice error={actionError} /> : null}
                    {notice ? <Callout tone="success">{notice}</Callout> : null}

                    {detail.demo ? (
                      <Callout tone="warning" title="Demo source — synthetic data">
                        This request only affects a fictional record owned by your account. No third-party system is
                        contacted and no real dark web copy is removed.
                      </Callout>
                    ) : null}

                    <dl className="detail-list">
                      <div><dt>Finding</dt><dd>{detail.finding?.sourceLabel || '—'}</dd></div>
                      <div><dt>Masked identity</dt><dd className="mono">{detail.finding?.maskedValue || '—'}</dd></div>
                      <div><dt>Data categories</dt><dd>{detail.finding?.dataClasses?.join(', ') || '—'}</dd></div>
                      <div><dt>Recipient</dt><dd>{detail.channelKey}</dd></div>
                      <div><dt>Approval</dt><dd>{detail.approval ? formatDateTime(detail.approval.approvedAt) : 'Not approved'}</dd></div>
                      <div><dt>Source reference</dt><dd className="mono">{detail.providerReference || '—'}</dd></div>
                    </dl>

                    {detail.status === 'draft' ? (
                      <>
                        <Field label="Request text" htmlFor="removal-draft" hint="Only the minimum necessary information is included. Edit before approving.">
                          <Textarea
                            id="removal-draft"
                            rows={10}
                            value={draftText}
                            onChange={(event) => setDraftText(event.target.value)}
                          />
                        </Field>
                        <div className="inline-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!draftChanged || busy === 'draft'}
                            loading={busy === 'draft'}
                            onClick={() =>
                              run(
                                'draft',
                                () =>
                                  api(`/removals/${detail.id}/draft`, {
                                    method: 'PATCH',
                                    body: { text: draftText, version: detail.contentVersion },
                                  }),
                                'Draft saved. Any previous approval was cleared.',
                              )
                            }
                          >
                            Save draft
                          </Button>
                          <span className="hint">Version {detail.contentVersion}</span>
                        </div>
                        <div className="approval-box">
                          <h3 className="subhead">Approve this exact payload</h3>
                          <p className="hint">
                            Approval is bound to the current text hash and expires after 15 minutes. Re-enter your
                            password to confirm the submission.
                          </p>
                          <Field label="Account password" htmlFor="approval-password">
                            <Input
                              id="approval-password"
                              type="password"
                              autoComplete="current-password"
                              value={password}
                              onChange={(event) => setPassword(event.target.value)}
                            />
                          </Field>
                          <Button
                            size="sm"
                            loading={busy === 'approve'}
                            disabled={draftChanged}
                            onClick={async () => {
                              const result = await run(
                                'approve',
                                () =>
                                  api(`/removals/${detail.id}/approve`, {
                                    method: 'POST',
                                    body: {
                                      version: detail.contentVersion,
                                      contentHash: detail.contentHash,
                                      password,
                                    },
                                  }),
                                'Approved. Submit when you are ready.',
                              );
                              if (result) setPassword('');
                            }}
                          >
                            <ShieldCheck size={15} /> Approve request
                          </Button>
                          {draftChanged ? <p className="hint">Save the edited draft before approving.</p> : null}
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          <h3 className="subhead">Submitted payload</h3>
                          <pre className="draft-preview">{detail.draft}</pre>
                        </div>
                        <div className="inline-actions">
                          {detail.status === 'approved' ? (
                            <Button
                              size="sm"
                              loading={busy === 'submit'}
                              onClick={() =>
                                run('submit', () => api(`/removals/${detail.id}/submit`, { method: 'POST' }), 'Queued for the authorised demo source.')
                              }
                            >
                              Submit to demo source
                            </Button>
                          ) : null}
                          {detail.status === 'provider_reported_removed' ? (
                            <Button
                              size="sm"
                              loading={busy === 'verify'}
                              onClick={() =>
                                run('verify', () => api(`/removals/${detail.id}/verify`, { method: 'POST' }), 'Verification requested. It checks the exact record.')
                              }
                            >
                              Verify at source
                            </Button>
                          ) : null}
                          {['draft', 'approved', 'queued'].includes(detail.status) ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={busy === 'cancel'}
                              onClick={() =>
                                run('cancel', () => api(`/removals/${detail.id}/cancel`, { method: 'POST' }), 'Request cancelled.')
                              }
                            >
                              Cancel request
                            </Button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                </Panel>

                <Panel title="Timeline">
                  <ol className="timeline">
                    {detail.timeline.map((entry) => (
                      <li key={entry.id}>
                        <span className="timeline-dot" aria-hidden="true" />
                        <div>
                          <strong>{entry.toLabel}</strong>
                          <small>
                            {formatDateTime(entry.createdAt)} · {entry.actorType}
                            {entry.reasonCode ? ` · ${entry.reasonCode.replaceAll('_', ' ').toLowerCase()}` : ''}
                          </small>
                        </div>
                      </li>
                    ))}
                  </ol>
                </Panel>

                <Panel title="Verification evidence">
                  {detail.evidence.length === 0 ? (
                    <p className="body-text">
                      No verification has been recorded. A provider reporting success is not the same as an independent
                      recheck.
                    </p>
                  ) : (
                    <ul className="evidence-list">
                      {detail.evidence.map((entry) => (
                        <li key={entry.id}>
                          <Badge tone={entry.result === 'absent' ? 'success' : 'warning'}>{entry.result}</Badge>
                          <div>
                            <strong>{entry.method}</strong>
                            <small>
                              {entry.evidenceType} · {entry.scope} · {formatDateTime(entry.checkedAt)}
                            </small>
                            {entry.reference ? <small className="mono">{entry.reference}</small> : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  {detail.status === 'verified_removed' ? (
                    <Callout tone="success" title="Verified at the demo source">
                      The exact synthetic record is absent after an authorised recheck. This says nothing about copies
                      on other systems, and a future reappearance would create a new event rather than erasing history.
                    </Callout>
                  ) : null}
                  {detail.status === 'failed' || detail.status === 'verification_unavailable' ? (
                    <Callout tone="danger" title="Not verified">
                      The record could not be confirmed absent. Use the mitigation guidance on the finding instead of
                      treating the request as complete.
                    </Callout>
                  ) : null}
                </Panel>

                <Callout tone="info" title="Escalation is not automation">
                  <p>
                    For sources without an authorised channel, use the organisation’s official privacy process. In India
                    you can report suspected cyber fraud at{' '}
                    <a href="https://cybercrime.gov.in/" target="_blank" rel="noreferrer noopener">
                      cybercrime.gov.in
                    </a>
                    . PrivacyGuard cannot submit a government complaint for you.
                  </p>
                  <p className="small">
                    <ShieldAlert size={14} /> Never contact anyone using details found in leaked data.
                  </p>
                </Callout>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
