import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck } from 'lucide-react';
import { api, setCsrfToken } from './lib/api.js';
import { Button, Callout, ErrorNotice, Field, Input } from './components/ui.jsx';

const AuthContext = createContext(null);

export function useAuth() {
  return useContext(AuthContext);
}

function resetTokenFromHash() {
  if (typeof window === 'undefined') return null;
  if (!window.location.hash.startsWith('#/reset')) return null;
  const query = window.location.hash.split('?')[1] || '';
  return new URLSearchParams(query).get('token');
}

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null });

  const refresh = useCallback(async () => {
    try {
      const data = await api('/auth/me', { silent401: true });
      setCsrfToken(data.csrfToken);
      setState({ status: 'authenticated', user: data.user });
      return data.user;
    } catch (error) {
      if (error.status === 401) {
        setState({ status: 'anonymous', user: null });
        return null;
      }
      setState({ status: 'anonymous', user: null });
      return null;
    }
  }, []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => {
      setCsrfToken(null);
      setState({ status: 'anonymous', user: null });
    };
    window.addEventListener('pg:unauthorized', onUnauthorized);
    return () => window.removeEventListener('pg:unauthorized', onUnauthorized);
  }, [refresh]);

  const login = useCallback(async (email, password) => {
    const data = await api('/auth/login', { method: 'POST', body: { email, password } });
    setCsrfToken(data.csrfToken);
    setState({ status: 'authenticated', user: data.user });
    return data.user;
  }, []);

  const register = useCallback(async (email, password) => {
    const data = await api('/auth/register', { method: 'POST', body: { email, password } });
    setCsrfToken(data.csrfToken);
    setState({ status: 'authenticated', user: data.user });
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // Session may already be expired; clear locally either way.
    }
    setCsrfToken(null);
    setState({ status: 'anonymous', user: null });
  }, []);

  const signOutLocal = useCallback(() => {
    setCsrfToken(null);
    setState({ status: 'anonymous', user: null });
  }, []);

  const value = useMemo(
    () => ({ ...state, login, register, logout, refresh, signOutLocal }),
    [state, login, register, logout, refresh, signOutLocal],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthScreen() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState(resetTokenFromHash() ? 'reset' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [resetToken, setResetToken] = useState(() => resetTokenFromHash() || '');

  useEffect(() => {
    if (mode === 'reset' && !resetToken) {
      const token = resetTokenFromHash();
      if (token) setResetToken(token);
    }
  }, [mode, resetToken]);

  function switchMode(next) {
    setMode(next);
    setError(null);
    setNotice('');
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      if (mode === 'login') {
        await login(email, password);
      } else if (mode === 'register') {
        await register(email, password);
      } else if (mode === 'forgot') {
        const data = await api('/auth/forgot-password', { method: 'POST', body: { email } });
        setNotice(data.message);
      } else if (mode === 'reset') {
        await api('/auth/reset-password', { method: 'POST', body: { token: resetToken, password } });
        if (window.location.hash.startsWith('#/reset')) window.location.hash = '#/overview';
        setNotice('Password changed. Sign in with your new password.');
        setPassword('');
        setMode('login');
      }
    } catch (requestError) {
      setError(requestError);
    } finally {
      setBusy(false);
    }
  }

  const title =
    mode === 'register'
      ? 'Create your account'
      : mode === 'forgot'
        ? 'Reset your password'
        : mode === 'reset'
          ? 'Choose a new password'
          : 'Welcome back';

  const subtitle =
    mode === 'register'
      ? 'A verified account keeps every scan, finding and request separate from everyone else.'
      : mode === 'forgot'
        ? 'We will send a one-time link if an account exists for that address.'
        : mode === 'reset'
          ? 'Reset links are single use and expire after 30 minutes.'
          : 'Sign in to review your verified identities, findings and remediation cases.';

  return (
    <div className="auth-shell">
      <aside className="auth-brand">
        <div className="auth-brand-inner">
          <div className="brand-lockup">
            <ShieldCheck size={34} aria-hidden="true" />
            <div>
              <span>PrivacyGuard</span>
              <small>YOUR IDENTITY. YOUR CONTROL.</small>
            </div>
          </div>
          <h1>Know where your information is exposed. Take informed action.</h1>
          <p className="auth-pitch">
            Verify an identity, consent to a check, and see exactly which sources responded. PrivacyGuard separates
            match confidence from harm severity and never claims removal it cannot prove.
          </p>
          <ul className="auth-points">
            <li><LockKeyhole size={17} aria-hidden="true" /> Identities are encrypted at rest and shown masked.</li>
            <li><ShieldCheck size={17} aria-hidden="true" /> Demo mode works fully offline with synthetic records.</li>
            <li><ArrowRight size={17} aria-hidden="true" /> Removal is only offered where an authorised channel exists.</li>
          </ul>
          <div className="auth-foot">
            <span className="auth-demo-tag">DEMO MODE AVAILABLE</span>
            <p>No breach subscription, SMS account or AI key is needed to complete the core workflow.</p>
          </div>
        </div>
      </aside>

      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-heading">
            <span className="eyebrow">PRIVACYGUARD ACCOUNT</span>
            <h2>{title}</h2>
            <p>{subtitle}</p>
          </div>

          {mode !== 'reset' && mode !== 'forgot' ? (
            <div className="auth-tabs" role="tablist" aria-label="Account access">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                className={mode === 'login' ? 'active' : ''}
                onClick={() => switchMode('login')}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                className={mode === 'register' ? 'active' : ''}
                onClick={() => switchMode('register')}
              >
                Create account
              </button>
            </div>
          ) : null}

          <form onSubmit={submit} className="auth-form" noValidate>
            {mode !== 'reset' ? (
              <Field label="Email address" htmlFor="auth-email">
                <Input
                  id="auth-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  placeholder="you@example.com"
                />
              </Field>
            ) : null}

            {mode !== 'forgot' ? (
              <Field
                label={mode === 'reset' ? 'New password' : 'Password'}
                htmlFor="auth-password"
                hint={mode === 'register' || mode === 'reset' ? 'At least 12 characters. A passphrase works well.' : undefined}
              >
                <div className="password-field">
                  <Input
                    id="auth-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                    minLength={mode === 'login' ? undefined : 12}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </Field>
            ) : null}

            {error ? <ErrorNotice error={error} /> : null}
            {notice ? <Callout tone="success">{notice}</Callout> : null}

            <Button type="submit" loading={busy} className="btn-block">
              {mode === 'login'
                ? 'Sign in'
                : mode === 'register'
                  ? 'Create account'
                  : mode === 'forgot'
                    ? 'Send reset link'
                    : 'Set new password'}
              <ArrowRight size={16} aria-hidden="true" />
            </Button>
          </form>

          <div className="auth-links">
            {mode === 'login' ? (
              <button type="button" className="link-button" onClick={() => switchMode('forgot')}>
                Forgot your password?
              </button>
            ) : null}
            {mode === 'forgot' || mode === 'reset' ? (
              <button type="button" className="link-button" onClick={() => switchMode('login')}>
                Back to sign in
              </button>
            ) : null}
          </div>

          <p className="auth-legal">
            Demo data is synthetic. Do not enter real leaked data. PrivacyGuard cannot delete information from criminal
            forums or guarantee that a copy does not exist elsewhere.
          </p>
        </div>
      </main>
    </div>
  );
}
