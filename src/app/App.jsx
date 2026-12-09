import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  FileX2,
  Fingerprint,
  LayoutDashboard,
  LogOut,
  Menu,
  ScanSearch,
  Settings as SettingsIcon,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { AuthScreen, useAuth } from '../auth.jsx';
import { api } from '../lib/api.js';
import { Badge } from '../components/ui.jsx';
import Overview from '../pages/Overview.jsx';
import Identities from '../pages/Identities.jsx';
import Scanner from '../pages/Scanner.jsx';
import Findings from '../pages/Findings.jsx';
import Removals from '../pages/Removals.jsx';
import Assistant from '../pages/Assistant.jsx';
import Monitoring from '../pages/Monitoring.jsx';
import Notifications from '../pages/Notifications.jsx';
import Settings from '../pages/Settings.jsx';

const PAGES = {
  overview: { label: 'Overview', icon: LayoutDashboard, component: Overview },
  identities: { label: 'Identities', icon: Fingerprint, component: Identities },
  scanner: { label: 'Exposure scanner', icon: ScanSearch, component: Scanner },
  findings: { label: 'Exposed information', icon: ShieldAlert, component: Findings },
  removals: { label: 'Removal centre', icon: FileX2, component: Removals },
  assistant: { label: 'Privacy assistant', icon: Sparkles, component: Assistant },
  monitoring: { label: 'Monitoring', icon: Activity, component: Monitoring },
  notifications: { label: 'Notifications', icon: Bell, component: Notifications },
  settings: { label: 'Settings', icon: SettingsIcon, component: Settings },
};

const NAV = ['overview', 'identities', 'scanner', 'findings', 'removals', 'assistant', 'monitoring', 'settings'];

function parseHash() {
  if (typeof window === 'undefined') return { key: 'overview', params: {} };
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [rawKey, query = ''] = raw.split('?');
  const key = PAGES[rawKey] ? rawKey : 'overview';
  return { key, params: Object.fromEntries(new URLSearchParams(query)) };
}

export default function App() {
  const { status, user, logout } = useAuth();
  const [route, setRoute] = useState(parseHash);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [unread, setUnread] = useState(0);
  const [health, setHealth] = useState(null);

  useEffect(() => {
    const onHash = () => {
      setRoute(parseHash());
      setDrawerOpen(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const onChanged = () => setRefreshKey((value) => value + 1);
    window.addEventListener('pg:changed', onChanged);
    return () => window.removeEventListener('pg:changed', onChanged);
  }, []);

  useEffect(() => {
    if (status !== 'authenticated') return undefined;
    api('/health')
      .then((data) => setHealth(data))
      .catch(() => setHealth(null));
    let active = true;
    const load = () =>
      api('/notifications?limit=1')
        .then((data) => {
          if (active) setUnread(data.unread || 0);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [status, refreshKey]);

  const Page = useMemo(() => PAGES[route.key].component, [route.key]);

  function navigate(key, params = {}) {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== ''),
    ).toString();
    const next = `#/${key}${query ? `?${query}` : ''}`;
    if (window.location.hash === next) {
      setRoute({ key, params });
    } else {
      window.location.hash = next;
    }
    setDrawerOpen(false);
  }

  if (status === 'loading') {
    return (
      <div className="splash" role="status" aria-live="polite">
        <ShieldCheck size={40} aria-hidden="true" />
        <p>Opening your private workspace…</p>
      </div>
    );
  }

  if (status !== 'authenticated' || !user) {
    return <AuthScreen />;
  }

  const demoMode = health?.mode !== 'live-capable';

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <div
        className={`sidebar-backdrop${drawerOpen ? ' show' : ''}`}
        aria-hidden="true"
        onClick={() => setDrawerOpen(false)}
      />
      <aside className={`sidebar${drawerOpen ? ' open' : ''}`} aria-label="Primary navigation">
        <div className="brand">
          <ShieldCheck size={30} aria-hidden="true" />
          <div>
            <span>PrivacyGuard</span>
            <small>YOUR IDENTITY. YOUR CONTROL.</small>
          </div>
          <button
            type="button"
            className="icon-button sidebar-close"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="nav-group">
          <span className="navlabel">Workspace</span>
          {NAV.map((key) => {
            const { label, icon: Icon } = PAGES[key];
            const active = route.key === key;
            return (
              <button
                type="button"
                key={key}
                className={`nav-item${active ? ' active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(key)}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{label}</span>
                {key === 'notifications' && unread ? <span className="nav-count">{unread}</span> : null}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="account-chip">
            <span className="avatar" aria-hidden="true">
              {(user.email || '?').slice(0, 1).toUpperCase()}
            </span>
            <div>
              <strong>{user.emailMasked}</strong>
              <small>{user.emailVerified ? 'Verified account' : 'Email unverified'}</small>
            </div>
          </div>
          <button type="button" className="nav-item" onClick={logout}>
            <LogOut size={17} aria-hidden="true" />
            <span>Sign out</span>
          </button>
          <small className="version">
            v{health?.version || user.releaseVersion || '0.7.0'} · {health?.database || 'local store'}
          </small>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button mobile-only"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation"
            aria-expanded={drawerOpen}
          >
            <Menu size={19} />
          </button>
          <span className="topbar-title">{PAGES[route.key].label}</span>
          <span className="topbar-spacer" />
          <Badge tone={demoMode ? 'gold' : 'success'}>{demoMode ? 'Demo workspace' : 'Live-capable'}</Badge>
          <button
            type="button"
            className="icon-button bell"
            onClick={() => navigate('notifications')}
            aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
          >
            <Bell size={18} />
            {unread ? <span className="bell-count">{unread > 9 ? '9+' : unread}</span> : null}
          </button>
        </header>

        <main id="main-content" className="content" tabIndex={-1}>
          <Page
            navigate={navigate}
            refreshKey={refreshKey}
            focusId={route.params.id}
          />
          <footer className="app-footer">
            <span>PrivacyGuard · Built for privacy, not surveillance.</span>
            <span className="footer-links">
              <a href="https://cybercrime.gov.in/" target="_blank" rel="noreferrer noopener">
                Official cybercrime reporting
              </a>
              <span aria-hidden="true">·</span>
              <span>Policy {user.policyVersion}</span>
            </span>
          </footer>
        </main>
      </div>
    </div>
  );
}
