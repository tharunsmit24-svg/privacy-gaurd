import { useState } from 'react';
import { Fingerprint, Mail, Phone, Plus, ShieldCheck, Trash2, Zap } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDate } from '../lib/format.js';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Panel,
  Select,
  Spinner,
  StatusBadge,
} from '../components/ui.jsx';

export default function Identities({ navigate, refreshKey }) {
  const { data, loading, error, reload } = useAsync(() => api('/identities'), [refreshKey]);
  const [form, setForm] = useState({ type: 'email', value: '' });
  const [busy, setBusy] = useState('');
  const [formError, setFormError] = useState(null);
  const [notice, setNotice] = useState('');
  const [verifyTarget, setVerifyTarget] = useState(null);
  const [code, setCode] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);

  const items = data?.items || [];

  async function run(label, task) {
    setBusy(label);
    setFormError(null);
    setNotice('');
    try {
      const result = await task();
      notifyChange();
      reload();
      return result;
    } catch (requestError) {
      setFormError(requestError);
      return null;
    } finally {
      setBusy('');
    }
  }

  async function addDemo(type) {
    const result = await run(`demo-${type}`, () =>
      api('/identities/demo', { method: 'POST', body: { type } }),
    );
    if (result) setNotice(`Synthetic ${type} identity created with fictional records. It exists only in your account.`);
  }

  async function addIdentity(event) {
    event.preventDefault();
    const result = await run('add', () =>
      api('/identities', { method: 'POST', body: { type: form.type, value: form.value } }),
    );
    if (result) {
      setForm({ type: form.type, value: '' });
      setNotice(
        result.verification?.sent
          ? `Identity added. A confirmation code was sent (${result.verification.delivery === 'smtp' ? 'email' : 'development mail catcher'}).`
          : result.verification?.message || 'Identity added. Verify ownership before scanning it.',
      );
      if (result.identity?.verificationStatus === 'pending' && result.identity.type === 'email') {
        setVerifyTarget(result.identity);
      }
    }
  }

  async function sendCode(identity) {
    const result = await run(`send-${identity.id}`, () =>
      api(`/identities/${identity.id}/send-code`, { method: 'POST' }),
    );
    if (result) {
      setVerifyTarget(identity);
      setCode('');
      setNotice(
        result.delivery === 'smtp'
          ? 'Confirmation code sent by email. It expires in 10 minutes.'
          : 'Confirmation code written to data/dev-mail.log (development mail catcher). It is never returned to the browser.',
      );
    }
  }

  async function verify(event) {
    event.preventDefault();
    if (!verifyTarget) return;
    const result = await run(`verify-${verifyTarget.id}`, () =>
      api(`/identities/${verifyTarget.id}/verify`, { method: 'POST', body: { code } }),
    );
    if (result) {
      setVerifyTarget(null);
      setCode('');
      setNotice('Identity verified. You can now grant scan consent for it.');
    }
  }

  async function simulate(identity) {
    const result = await run(`simulate-${identity.id}`, () =>
      api(`/identities/${identity.id}/simulate-exposure`, { method: 'POST' }),
    );
    if (result) setNotice(`Added a fictional record (${result.sourceLabel}). Run a check to see it appear.`);
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const result = await run('delete', () => api(`/identities/${deleteTarget.id}`, { method: 'DELETE' }));
    if (result) {
      setNotice('Identity removed. Its consent, monitoring schedule and synthetic records were removed too.');
      setDeleteTarget(null);
    }
  }

  if (loading && !data) return <Spinner label="Loading identities" />;
  if (error) return <ErrorNotice error={error} onRetry={reload} />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">MONITORED IDENTITIES</span>
          <h1>Identities you have proven you own.</h1>
          <p className="page-lead">
            A monitored identity is separate from your login. Values are encrypted with AES-256-GCM and returned to the
            browser only in masked form.
          </p>
        </div>
        <div className="page-actions">
          <Button onClick={() => addDemo('email')} loading={busy === 'demo-email'}>
            <Plus size={16} /> Demo email
          </Button>
          <Button variant="secondary" onClick={() => addDemo('phone')} loading={busy === 'demo-phone'}>
            Demo phone
          </Button>
        </div>
      </header>

      {formError ? <ErrorNotice error={formError} /> : null}
      {notice ? <Callout tone="success">{notice}</Callout> : null}

      <div className="identity-layout">
        <div className="stack">
          <Panel title="Your identities" description="Only verified or demo identities can be scanned.">
            {items.length === 0 ? (
              <EmptyState
                icon={Fingerprint}
                title="No identities yet"
                action={
                  <Button size="sm" onClick={() => addDemo('email')} loading={busy === 'demo-email'}>
                    Create a demo identity
                  </Button>
                }
              >
                Add a synthetic identity to explore every step without sending real data anywhere.
              </EmptyState>
            ) : (
              <ul className="identity-list">
                {items.map((identity) => (
                  <li key={identity.id} className="identity-card">
                    <div className="identity-icon">
                      {identity.type === 'phone' ? <Phone size={19} /> : <Mail size={19} />}
                    </div>
                    <div className="identity-body">
                      <div className="row-wrap">
                        <strong>{identity.maskedValue}</strong>
                        <Badge tone={identity.demo ? 'gold' : 'neutral'}>{identity.demo ? 'Synthetic demo' : 'Real'}</Badge>
                        <StatusBadge status={identity.verificationStatus} />
                      </div>
                      <p className="hint">
                        {identity.type === 'email' ? 'Email address' : 'Phone number'} · added {formatDate(identity.createdAt)}
                        {identity.verifiedAt ? ` · verified ${formatDate(identity.verifiedAt)}` : ''}
                      </p>
                      <p className="body-text small">{identity.verificationNote}</p>
                      <div className="inline-actions">
                        {identity.verificationStatus === 'pending' && identity.type === 'email' ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => sendCode(identity)}
                            loading={busy === `send-${identity.id}`}
                          >
                            <ShieldCheck size={15} /> Send code
                          </Button>
                        ) : null}
                        {identity.demo ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => simulate(identity)}
                            loading={busy === `simulate-${identity.id}`}
                          >
                            <Zap size={15} /> Add synthetic exposure
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => navigate('scanner')}>
                          Use in scanner
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setDeleteTarget(identity)}
                          aria-label={`Remove ${identity.maskedValue}`}
                        >
                          <Trash2 size={15} /> Remove
                        </Button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <aside className="stack">
          <Panel title="Add an identity">
            <form onSubmit={addIdentity} className="stack-sm">
              <Field label="Type" htmlFor="identity-type">
                <Select
                  id="identity-type"
                  value={form.type}
                  onChange={(event) => setForm({ ...form, type: event.target.value })}
                >
                  <option value="email">Email address</option>
                  <option value="phone">Phone number</option>
                </Select>
              </Field>
              <Field
                label={form.type === 'email' ? 'Email address' : 'Phone number'}
                htmlFor="identity-value"
                hint={
                  form.type === 'email'
                    ? 'A confirmation code is sent to this address. Use an address you control.'
                    : 'International format with a country code, for example +919876543210.'
                }
              >
                <Input
                  id="identity-value"
                  type={form.type === 'email' ? 'email' : 'tel'}
                  value={form.value}
                  onChange={(event) => setForm({ ...form, value: event.target.value })}
                  placeholder={form.type === 'email' ? 'you@example.com' : '+919876543210'}
                  required
                />
              </Field>
              <Button type="submit" loading={busy === 'add'}>
                <Plus size={16} /> Add identity
              </Button>
              {form.type === 'phone' ? (
                <p className="hint">
                  SMS verification is not configured in this build. The number is stored as pending and cannot be
                  scanned. Demo phone identities are available for the workflow.
                </p>
              ) : null}
            </form>
          </Panel>

          <Callout tone="info" title="What is stored">
            <ul className="tight-list">
              <li>Encrypted identifier, a keyed lookup hash and a masked display value.</li>
              <li>Verification state and consent records, never the raw value in the browser.</li>
              <li>Deleting an identity removes its synthetic records and cancels queued work.</li>
            </ul>
          </Callout>
        </aside>
      </div>

      <Modal
        open={Boolean(verifyTarget)}
        onClose={() => setVerifyTarget(null)}
        title="Confirm identity ownership"
        description={verifyTarget ? `Enter the six-digit code sent for ${verifyTarget.maskedValue}.` : ''}
      >
        <form onSubmit={verify} className="stack-sm">
          <Field label="Confirmation code" htmlFor="identity-code" hint="Codes expire after 10 minutes and allow five attempts.">
            <Input
              id="identity-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              required
            />
          </Field>
          <div className="inline-actions">
            <Button type="submit" loading={busy === `verify-${verifyTarget?.id}`}>
              Confirm
            </Button>
            <Button
              variant="secondary"
              onClick={() => verifyTarget && sendCode(verifyTarget)}
              loading={busy === `send-${verifyTarget?.id}`}
            >
              Resend code
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Remove this identity?"
        description="This cannot be undone from the interface."
        footer={
          <div className="inline-actions">
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              Keep identity
            </Button>
            <Button variant="danger" onClick={confirmDelete} loading={busy === 'delete'}>
              Remove identity
            </Button>
          </div>
        }
      >
        <p className="body-text">
          Removing <strong>{deleteTarget?.maskedValue}</strong> revokes its consent, stops monitoring, cancels queued
          jobs and deletes its synthetic demo records. Existing findings remain in your history as a record of what was
          observed, but they are no longer monitored.
        </p>
      </Modal>
    </div>
  );
}
