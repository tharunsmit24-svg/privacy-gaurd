import { useMemo, useState } from 'react';
import { BrainCircuit, Copy, Sparkles } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { useAuth } from '../auth.jsx';
import {
  Badge,
  Button,
  Callout,
  CopyButton,
  ErrorNotice,
  Field,
  Panel,
  Select,
  Spinner,
  Textarea,
} from '../components/ui.jsx';

const SUGGESTIONS = [
  'What should I do first about an exposed password?',
  'Does a breach record mean my account was hacked?',
  'Can PrivacyGuard delete my data from the dark web?',
  'How can I reduce SIM-swap and phishing risk?',
  'What does a partial scan result mean?',
];

const REASONS = {
  AI_NOT_CONFIGURED: 'No external AI provider is configured.',
  AI_CONSENT_REQUIRED: 'You have not opted in to external AI guidance.',
  SENSITIVE_INPUT_RULES_ONLY: 'The question contained something that looks like a personal identifier or secret, so it stayed on this server.',
  AI_BUDGET_EXCEEDED: 'The daily AI request limit for this account has been reached.',
  AI_TIMEOUT_OR_NETWORK: 'The AI provider did not respond in time.',
  AI_RATE_LIMITED: 'The AI provider is rate limiting requests.',
  AI_UPSTREAM_ERROR: 'The AI provider returned an error.',
  AI_BAD_RESPONSE: 'The AI provider returned an unexpected response.',
  AI_BAD_JSON: 'The AI response was not valid JSON.',
  AI_INVALID_SCHEMA: 'The AI response did not match the required schema and was rejected.',
};

export default function Assistant({ refreshKey }) {
  const { user, refresh } = useAuth();
  const findingsResource = useAsync(() => api('/findings'), [refreshKey]);
  const consentsResource = useAsync(() => api('/consents'), [refreshKey]);
  const [findingId, setFindingId] = useState('');
  const [question, setQuestion] = useState(SUGGESTIONS[0]);
  const [busy, setBusy] = useState(false);
  const [guidance, setGuidance] = useState(null);
  const [error, setError] = useState(null);
  const [consentBusy, setConsentBusy] = useState(false);

  const findings = findingsResource.data?.items || [];
  const aiConsent = (consentsResource.data?.items || []).find(
    (consent) => consent.purpose === 'external_ai' && consent.active,
  );
  const checklist = useMemo(() => {
    if (!guidance?.actions) return '';
    return guidance.actions.map((action, index) => `${index + 1}. ${action.title} — ${action.description || action.detail}`).join('\n');
  }, [guidance]);

  async function ask(event) {
    event?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api('/guidance', {
        method: 'POST',
        body: { question, ...(findingId ? { findingId } : {}) },
      });
      setGuidance(result.guidance);
      refresh();
    } catch (requestError) {
      setError(requestError);
    } finally {
      setBusy(false);
    }
  }

  async function enableAiConsent() {
    setConsentBusy(true);
    try {
      await api('/consents', {
        method: 'POST',
        body: { purpose: 'external_ai', providerScope: 'openai' },
      });
      notifyChange();
      consentsResource.reload();
    } finally {
      setConsentBusy(false);
    }
  }

  if (findingsResource.loading && !findingsResource.data) return <Spinner label="Loading assistant context" />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">PRIVACY ASSISTANT</span>
          <h1>Plain-English guidance. Deterministic controls.</h1>
          <p className="page-lead">
            The assistant explains findings and suggests defensive actions. It cannot approve a scan, submit a removal,
            override risk scoring or promise deletion.
          </p>
        </div>
      </header>

      {error ? <ErrorNotice error={error} /> : null}

      <div className="assistant-layout">
        <div className="stack">
          <Panel title="Ask about your exposure">
            <form onSubmit={ask} className="stack-sm">
              <Field
                label="Finding context"
                htmlFor="assistant-finding"
                hint="Optional. Selecting a finding limits the answer to its verified metadata."
              >
                <Select id="assistant-finding" value={findingId} onChange={(event) => setFindingId(event.target.value)}>
                  <option value="">General privacy question</option>
                  {findings.map((finding) => (
                    <option key={finding.id} value={finding.id}>
                      {finding.sourceLabel} — {finding.maskedValue} ({finding.severity})
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="Your question" htmlFor="assistant-question" hint="Maximum 500 characters. Do not paste passwords, codes or real leaked records.">
                <Textarea
                  id="assistant-question"
                  rows={4}
                  maxLength={500}
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                  required
                />
              </Field>

              <div className="chip-list suggestions">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    className={`chip chip-button${question === suggestion ? ' active' : ''}`}
                    onClick={() => setQuestion(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>

              <div className="inline-actions">
                <Button type="submit" loading={busy}>
                  <Sparkles size={16} /> Get guidance
                </Button>
                <span className="hint">
                  {user?.ai?.configured
                    ? aiConsent
                      ? 'External AI is enabled with your consent.'
                      : 'Rules-only until you opt in to external AI.'
                    : 'This build uses the deterministic rules engine.'}
                </span>
              </div>
            </form>
          </Panel>

          {guidance ? (
            <Panel
              title="Guidance"
              action={
                <Badge tone={guidance.mode === 'ai' ? 'gold' : 'neutral'}>
                  {guidance.mode === 'ai' ? 'AI-generated guidance' : 'Standard guidance'}
                </Badge>
              }
            >
              <div className="stack-sm">
                {guidance.reason ? (
                  <Callout tone="info" title="Why this answer is rules-based">
                    {REASONS[guidance.reason] || guidance.reason.replaceAll('_', ' ').toLowerCase()}
                  </Callout>
                ) : null}
                <p className="lead-text">{guidance.summary}</p>
                <p className="body-text">{guidance.whyItMatters}</p>
                <p className="hint">{guidance.severityExplanation}</p>

                <div>
                  <div className="row-between">
                    <h3 className="subhead">Protective checklist</h3>
                    {checklist ? <CopyButton text={checklist} label="Copy checklist" /> : null}
                  </div>
                  <ol className="action-list">
                    {guidance.actions.map((action) => (
                      <li key={action.id}>
                        <strong>{action.title}</strong>
                        <p>{action.description || action.detail}</p>
                        {action.link ? (
                          <a href={action.link} target="_blank" rel="noreferrer noopener">
                            Open official reporting site
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>

                <div>
                  <h3 className="subhead">Limitations</h3>
                  <ul className="tight-list muted">
                    {guidance.limitations.map((limitation) => (
                      <li key={limitation}>{limitation}</li>
                    ))}
                  </ul>
                </div>
                <p className="hint mono">{guidance.policyVersion}</p>
              </div>
            </Panel>
          ) : null}
        </div>

        <aside className="stack">
          <Callout tone="info" title="What is sent to an AI provider">
            <p>
              Only category labels, source name, breach date, severity, match status and your redacted question. Never
              your email, phone, address, tokens or raw breach data.
            </p>
            <p className="small">
              Redaction cannot guarantee every identifier is removed, which is why obvious identifiers force a
              rules-only answer.
            </p>
          </Callout>

          {user?.ai?.configured ? (
            <Panel title="External AI consent">
              {aiConsent ? (
                <div className="stack-sm">
                  <Badge tone="success">Opted in</Badge>
                  <p className="body-text">
                    Redacted metadata may be sent to {user.ai.provider}. Daily limit: {user.ai.dailyLimit} requests.
                    Used today: {user.ai.usedToday}.
                  </p>
                  <p className="hint">Revoke this from Settings → Consent history at any time.</p>
                </div>
              ) : (
                <div className="stack-sm">
                  <p className="body-text">
                    External AI is optional. Without consent every answer comes from the deterministic rules engine,
                    which needs no key and no network request.
                  </p>
                  <Button size="sm" onClick={enableAiConsent} loading={consentBusy}>
                    <BrainCircuit size={15} /> Enable external AI
                  </Button>
                </div>
              )}
            </Panel>
          ) : (
            <Panel title="Guidance mode">
              <p className="body-text">
                AI_PROVIDER is not configured, so all guidance is generated locally by versioned rules. This is a real
                fallback, not a mock AI response.
              </p>
            </Panel>
          )}

          <Panel title="Good questions">
            <ul className="tight-list">
              <li>Start with credentials, then contact details, then removal.</li>
              <li>Ask what a specific severity means rather than for a privacy score.</li>
              <li>Use the removal centre for source-specific evidence, not the assistant.</li>
            </ul>
          </Panel>
        </aside>
      </div>
    </div>
  );
}
