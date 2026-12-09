import { useState } from 'react';
import {
  AlertTriangle,
  Database,
  Download,
  KeyRound,
  MailCheck,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api, downloadJson, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDate, formatDateTime } from '../lib/format.js';
import { useAuth } from '../auth.jsx';
import {
  Badge,
  Button,
  Callout,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Panel,
  Spinner,
  StatusBadge,
} from '../components/ui.jsx';

export default function Settings({ refreshKey }) {
  const { user, refresh, signOutLocal } = useAuth();
  const consentsResource = useAsync(() => api('/consents'), [refreshKey]);
  const systemResource = useAsync(async () => {
    const [providers, health] = await Promise.all([api('/providers'), api('/health')]);
    return { providers: providers.items, health };
  }, [refreshKey]);

  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [code, setCode] = useState('');
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '' });
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteForm, setDeleteForm] = useState({ password: '', confirmation: '' });

  async function run(label, task, message, { refreshUser = false } = {}) {
    setBusy(label);
    setError(null);
    setNotice('');
    try {
      const result = await task();
      if (message) setNotice(message);
      notifyChange();
      if (refreshUser) await refresh();
      return result;
    } catch (requestError) {
      setError(requestError);
      return null;
    } finally {
      setBusy('');
    }
  }

  if (!user) return <Spinner label="Loading account" />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">SETTINGS</span>
          <h1>Account, consent and data controls.</h1>
          <p className="page-lead">
            Every control here acts on PrivacyGuard records. It does not reach into third-party systems or promise
            deletion outside this application.
          </p>
        </div>
      </header>

      {error ? <ErrorNotice error={error} /> : null}
      {notice ? <Callout tone="success">{notice}</Callout> : null}

      <div className="settings-grid">
        <div className="stack">
          <Panel title="Account" description="This email signs you in. It is encrypted at rest.">
            <div className="stack-sm">
              <dl className="detail-list">
                <div><dt>Email</dt><dd>{user.email}</dd></div>
                <div><dt>Status</dt><dd><StatusBadge status={user.emailVerified ? 'verified' : 'pending'}>{user.emailVerified ? 'Verified' : 'Unverified'}</StatusBadge></dd></div>
                <div><dt>Created</dt><dd>{formatDate(user.createdAt)}</dd></div>
                <div><dt>Timezone</dt><dd>{user.settings.timezone}</dd></div>
              </dl>

              {!user.emailVerified ? (
                <div className="verify-box">
                  <h3 className="subhead">Verify your email</h3>
                  <p className="hint">
                    {user.delivery.mailMode === 'smtp'
                      ? 'A six-digit code is sent through the configured SMTP server.'
                      : 'SMTP is not configured. In development the code is written to data/dev-mail.log, never returned to the browser.'}
                  </p>
                  <div className="inline-actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={busy === 'send-code'}
                      onClick={() => run('send-code', () => api('/auth/send-code', { method: 'POST' }), 'Verification code requested. It expires in 10 minutes.')}
                    >
                      <MailCheck size={15} /> Send code
                    </Button>
                    <Input
                      aria-label="Verification code"
                      inputMode="numeric"
                      maxLength={6}
                      value={code}
                      onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                      placeholder="000000"
                      className="code-input"
                    />
                    <Button
                      size="sm"
                      loading={busy === 'verify'}
                      disabled={code.length !== 6}
                      onClick={() =>
                        run(
                          'verify',
                          () => api('/auth/verify-email', { method: 'POST', body: { code } }),
                          'Email verified. You can now add it as a monitored identity.',
                          { refreshUser: true },
                        )
                      }
                    >
                      Verify
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="hint">
                  <ShieldCheck size={14} /> Verified account email. Add it as a monitored identity from the Identities
                  page to use it in scans.
                </p>
              )}
            </div>
          </Panel>

          <Panel title="Password and sessions" description="Changing your password revokes every other session.">
            <form
              className="stack-sm"
              onSubmit={(event) => {
                event.preventDefault();
                run(
                  'password',
                  () =>
                    api('/auth/change-password', {
                      method: 'POST',
                      body: { currentPassword: passwords.currentPassword, newPassword: passwords.newPassword },
                    }),
                  'Password changed. Other sessions were revoked.',
                  { refreshUser: true },
                ).then((result) => {
                  if (result) setPasswords({ currentPassword: '', newPassword: '' });
                });
              }}
            >
              <Field label="Current password" htmlFor="current-password">
                <Input
                  id="current-password"
                  type="password"
                  autoComplete="current-password"
                  value={passwords.currentPassword}
                  onChange={(event) => setPasswords({ ...passwords, currentPassword: event.target.value })}
                  required
                />
              </Field>
              <Field label="New password" htmlFor="new-password" hint="At least 12 characters.">
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  value={passwords.newPassword}
                  onChange={(event) => setPasswords({ ...passwords, newPassword: event.target.value })}
                  required
                />
              </Field>
              <div className="inline-actions">
                <Button type="submit" size="sm" loading={busy === 'password'}>
                  <KeyRound size={15} /> Change password
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={busy === 'revoke'}
                  onClick={() => run('revoke', () => api('/auth/revoke-sessions', { method: 'POST' }), 'Other sessions revoked.')}
                >
                  Sign out other sessions
                </Button>
              </div>
            </form>
          </Panel>

          <Panel
            title="Consent history"
            description="Revoking consent immediately blocks queued and future external work."
          >
            {consentsResource.loading && !consentsResource.data ? (
              <Spinner label="Loading consent records" />
            ) : (consentsResource.data?.items || []).length === 0 ? (
              <p className="body-text">No consent has been granted yet.</p>
            ) : (
              <ul className="consent-list">
                {consentsResource.data.items.map((consent) => (
                  <li key={consent.id}>
                    <div>
                      <strong>{consent.purposeLabel}</strong>
                      <small>
                        {consent.identityMasked} · {consent.providerScope} · granted {formatDate(consent.grantedAt)}
                      </small>
                      <small className="mono">policy {consent.policyVersion}</small>
                    </div>
                    <div className="inline-actions">
                      <Badge tone={consent.active ? 'success' : 'neutral'}>{consent.active ? 'Active' : 'Revoked'}</Badge>
                      {consent.active ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busy === `revoke-${consent.id}`}
                          onClick={() =>
                            run(
                              `revoke-${consent.id}`,
                              () => api(`/consents/${consent.id}`, { method: 'DELETE' }),
                              'Consent revoked.',
                            ).then(() => consentsResource.reload())
                          }
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Your data" description="Export is generated from your own records and contains no secrets.">
            <div className="stack-sm">
              <div className="inline-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busy === 'export'}
                  onClick={() =>
                    run('export', () => downloadJson('/privacy/export', `privacyguard-export-${Date.now()}.json`), 'Export downloaded.')
                  }
                >
                  <Download size={15} /> Export my data (JSON)
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setResetOpen(true)}>
                  Reset synthetic demo data
                </Button>
                <Button size="sm" variant="danger" onClick={() => setDeleteOpen(true)}>
                  <Trash2 size={15} /> Delete account
                </Button>
              </div>
              <p className="hint">
                Account deletion removes PrivacyGuard records. Copies held by providers, third parties or encrypted
                backups until their retention expiry are outside this action.
              </p>
            </div>
          </Panel>
        </div>

        <aside className="stack">
          <Panel title="System status">
            {systemResource.loading && !systemResource.data ? (
              <Spinner label="Checking services" />
            ) : (
              <div className="stack-sm">
                <dl className="detail-list compact">
                  <div><dt>Store</dt><dd className="mono">{systemResource.data?.health?.database}</dd></div>
                  <div><dt>Mode</dt><dd><Badge tone={systemResource.data?.health?.mode === 'demo' ? 'gold' : 'success'}>{systemResource.data?.health?.mode}</Badge></dd></div>
                  <div><dt>Version</dt><dd className="mono">{systemResource.data?.health?.version}</dd></div>
                  <div><dt>AI provider</dt><dd>{user.ai.provider}{user.ai.configured ? ' (configured)' : ' (rules only)'}</dd></div>
                  <div><dt>Email delivery</dt><dd>{user.delivery.smtpConfigured ? 'SMTP configured' : `Development catcher (${user.delivery.mailMode})`}</dd></div>
                  <div><dt>SMS verification</dt><dd>{user.delivery.smsConfigured ? 'Configured' : 'Not configured'}</dd></div>
                </dl>
                <div>
                  <h3 className="subhead">Providers</h3>
                  <ul className="provider-status">
                    {(systemResource.data?.providers || []).map((provider) => (
                      <li key={provider.id}>
                        <div>
                          <strong>{provider.name}</strong>
                          <small>{provider.mode === 'demo' ? 'Synthetic, local only' : 'Live, requires credentials'}</small>
                        </div>
                        <Badge tone={provider.configured ? 'success' : 'warning'}>
                          {provider.configured ? 'Configured' : 'Not configured'}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </div>
                <p className="hint">
                  <Database size={14} /> MongoDB is the primary store. If it is unavailable in development, the app
                  uses data/privacyguard.json and labels it here.
                </p>
              </div>
            )}
          </Panel>

          <Callout tone="info" title="Policy and limitations">
            <ul className="tight-list">
              <li>Policy version {user.policyVersion}; release {user.releaseVersion}.</li>
              <li>No passwords, session tokens, encryption keys or raw leaked rows are exported.</li>
              <li>Phone verification and live breach checks stay unavailable until configured and authorised.</li>
              <li>A clean scan is not a guarantee of privacy.</li>
            </ul>
          </Callout>

          <Panel title="Privacy notice">
            <p className="body-text small">
              PrivacyGuard is an educational project. It does not scrape criminal markets, buy leaked datasets or
              contact third parties without an authorised channel. Do not enter real leaked records. Obtain legal and
              privacy review before any public deployment.
            </p>
          </Panel>
        </aside>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset synthetic demo data?"
        description="This recreates fictional records and clears demo findings, scans and removal cases."
        footer={
          <div className="inline-actions">
            <Button variant="secondary" onClick={() => setResetOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={busy === 'reset'}
              onClick={() =>
                run('reset', () => api('/demo/reset', { method: 'POST', body: { confirm: true } }), 'Synthetic demo data reset.', { refreshUser: false }).then((result) => {
                  if (result) setResetOpen(false);
                })
              }
            >
              Reset demo data
            </Button>
          </div>
        }
      >
        <Callout tone="warning" title="This only affects your account">
          Published synthetic records are recreated, and your demo findings, scans and removal cases are cleared. No
          real third-party system is touched.
        </Callout>
      </Modal>

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete your PrivacyGuard account"
        description="This cannot be undone from the interface."
        footer={
          <div className="inline-actions">
            <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
              Keep account
            </Button>
            <Button
              variant="danger"
              loading={busy === 'delete'}
              onClick={async () => {
                const result = await run(
                  'delete',
                  () =>
                    api('/privacy/account-delete', {
                      method: 'POST',
                      body: { password: deleteForm.password, confirmation: deleteForm.confirmation },
                    }),
                  null,
                );
                if (result) {
                  setDeleteOpen(false);
                  signOutLocal();
                  window.location.hash = '#/overview';
                }
              }}
            >
              Delete account
            </Button>
          </div>
        }
      >
        <div className="stack-sm">
          <Callout tone="danger" title="What is removed">
            Your sessions, identities, consent records, findings, scans, removal cases, notifications, synthetic records
            and scheduled jobs are deleted. A minimal audit event without personal data is retained. Encrypted backups
            expire on their own schedule.
          </Callout>
          <Field label="Account password" htmlFor="delete-password">
            <Input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              value={deleteForm.password}
              onChange={(event) => setDeleteForm({ ...deleteForm, password: event.target.value })}
            />
          </Field>
          <Field label="Type DELETE MY ACCOUNT" htmlFor="delete-confirmation">
            <Input
              id="delete-confirmation"
              value={deleteForm.confirmation}
              onChange={(event) => setDeleteForm({ ...deleteForm, confirmation: event.target.value })}
              placeholder="DELETE MY ACCOUNT"
            />
          </Field>
          <p className="hint">
            <AlertTriangle size={14} /> Sign in again if you are unsure. This action revokes every session.
          </p>
        </div>
      </Modal>
    </div>
  );
}
