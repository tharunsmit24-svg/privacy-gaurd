import { Bell, CheckCheck } from 'lucide-react';
import { api, notifyChange } from '../lib/api.js';
import { useAsync } from '../lib/hooks.js';
import { formatDateTime, timeAgo } from '../lib/format.js';
import { Badge, Button, EmptyState, ErrorNotice, Panel, Spinner } from '../components/ui.jsx';

export default function Notifications({ navigate, refreshKey }) {
  const { data, loading, error, reload } = useAsync(() => api('/notifications'), [refreshKey]);

  async function markRead(id) {
    await api(`/notifications/${id}/read`, { method: 'PATCH' });
    notifyChange();
    reload();
  }

  async function markAll() {
    await api('/notifications/read-all', { method: 'POST' });
    notifyChange();
    reload();
  }

  if (loading && !data) return <Spinner label="Loading notifications" />;
  if (error) return <ErrorNotice error={error} onRetry={reload} />;

  const items = data?.items || [];

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">NOTIFICATIONS</span>
          <h1>Alerts without sensitive payloads.</h1>
          <p className="page-lead">
            Messages never include leaked values, passwords or breach details. Each one links back to an authenticated
            record in your workspace.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="secondary" onClick={markAll} disabled={!data?.unread}>
            <CheckCheck size={16} /> Mark all read
          </Button>
        </div>
      </header>

      <Panel
        title={`Inbox${data?.unread ? ` · ${data.unread} unread` : ''}`}
        description="Deduplicated per event, so a retry does not create a second alert."
      >
        {items.length === 0 ? (
          <EmptyState icon={Bell} title="No notifications yet">
            Alerts appear when a scheduled check finds something new or a removal status changes. Manual scans create
            findings without pretending to be an alert storm.
          </EmptyState>
        ) : (
          <ul className="notification-list">
            {items.map((item) => (
              <li key={item.id} className={item.readAt ? '' : 'unread'}>
                <span className="notification-dot" aria-hidden="true" />
                <div className="notification-body">
                  <div className="row-wrap">
                    <strong>{item.title}</strong>
                    <Badge tone={item.readAt ? 'neutral' : 'gold'}>{item.readAt ? 'Read' : 'Unread'}</Badge>
                  </div>
                  <p>{item.message}</p>
                  <small>{formatDateTime(item.createdAt)} · {timeAgo(item.createdAt)}</small>
                </div>
                <div className="inline-actions">
                  {item.targetId ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => navigate(item.type.startsWith('removal') ? 'removals' : 'findings', { id: item.targetId })}
                    >
                      Open record
                    </Button>
                  ) : null}
                  {!item.readAt ? (
                    <Button size="sm" variant="secondary" onClick={() => markRead(item.id)}>
                      Mark read
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
