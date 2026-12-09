import { useEffect, useId, useState } from 'react';
import { AlertCircle, Check, Copy, Loader2, X } from 'lucide-react';
import { dataClassLabel, severityTone, statusTone, titleCase } from '../lib/format.js';

export function Button({ variant = 'primary', size, loading = false, children, className = '', ...props }) {
  return (
    <button
      type="button"
      className={`btn btn-${variant}${size === 'sm' ? ' btn-sm' : ''}${className ? ` ${className}` : ''}`}
      disabled={loading || props.disabled}
      {...props}
    >
      {loading ? <Loader2 size={16} className="spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, htmlFor, children, optional }) {
  return (
    <div className="field">
      {label ? (
        <label htmlFor={htmlFor}>
          {label}
          {optional ? <span className="optional"> (optional)</span> : null}
        </label>
      ) : null}
      {children}
      {hint && !error ? <p className="hint">{hint}</p> : null}
      {error ? <p className="error-text" role="alert">{error}</p> : null}
    </div>
  );
}

export function Input({ className = '', ...props }) {
  return <input className={`input ${className}`} {...props} />;
}

export function Textarea({ className = '', ...props }) {
  return <textarea className={`textarea ${className}`} {...props} />;
}

export function Select({ className = '', children, ...props }) {
  return (
    <select className={`select ${className}`} {...props}>
      {children}
    </select>
  );
}

export function Panel({ title, description, action, children, className = '', tone }) {
  return (
    <section className={`panel${tone ? ` panel-${tone}` : ''}${className ? ` ${className}` : ''}`}>
      {title || action ? (
        <div className="panel-head">
          <div>
            {title ? <h2 className="panel-title">{title}</h2> : null}
            {description ? <p className="panel-description">{description}</p> : null}
          </div>
          {action ? <div className="panel-action">{action}</div> : null}
        </div>
      ) : null}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Badge({ tone = 'neutral', children, dot = false }) {
  return (
    <span className={`badge badge-${tone}`}>
      {dot ? <span className="badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function SeverityBadge({ severity, score }) {
  return (
    <span className={`badge badge-${severityTone(severity)}`}>
      <span className="badge-dot" aria-hidden="true" />
      {titleCase(severity || 'unassessed')}
      {Number.isFinite(score) ? <span className="badge-score">{score}</span> : null}
    </span>
  );
}

export function StatusBadge({ status, children }) {
  return (
    <span className={`badge badge-${statusTone(status)}`}>
      {children || titleCase(status || 'unknown')}
    </span>
  );
}

export function DataClasses({ values = [] }) {
  return (
    <span className="chip-list">
      {values.map((value) => (
        <span className="chip" key={value}>
          {dataClassLabel(value)}
        </span>
      ))}
    </span>
  );
}

export function StatCard({ label, value, note, icon: Icon, accent }) {
  return (
    <div className={`stat-card${accent ? ` stat-${accent}` : ''}`}>
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        {Icon ? <Icon size={17} aria-hidden="true" /> : null}
      </div>
      <strong className="stat-value">{value}</strong>
      {note ? <span className="stat-note">{note}</span> : null}
    </div>
  );
}

export function Spinner({ label = 'Loading' }) {
  return (
    <div className="loading-state" role="status" aria-live="polite">
      <Loader2 size={18} className="spin" aria-hidden="true" />
      <span>{label}…</span>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="empty-state">
      {Icon ? <Icon size={26} aria-hidden="true" /> : null}
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function ErrorNotice({ error, onRetry, children }) {
  if (!error) return null;
  return (
    <div className="callout callout-danger" role="alert">
      <AlertCircle size={18} aria-hidden="true" />
      <div>
        <strong>{children || 'Something needs attention'}</strong>
        <p>{error.message || String(error)}</p>
        {error.code ? <p className="mono muted">{error.code}</p> : null}
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function Callout({ tone = 'info', title, children, action }) {
  return (
    <div className={`callout callout-${tone}`}>
      <div>
        {title ? <strong>{title}</strong> : null}
        <div className="callout-text">{children}</div>
        {action ? <div className="callout-action">{action}</div> : null}
      </div>
    </div>
  );
}

export function Modal({ open, onClose, title, description, children, footer, wide = false }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKeyDown);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose?.();
    }}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close dialog">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, description, disabled = false }) {
  const id = useId();
  return (
    <div className={`toggle-row${disabled ? ' is-disabled' : ''}`}>
      <div>
        <label htmlFor={id}>{label}</label>
        {description ? <p className="hint">{description}</p> : null}
      </div>
      <input
        id={id}
        type="checkbox"
        className="switch"
        checked={Boolean(checked)}
        onChange={(event) => onChange?.(event.target.checked)}
        disabled={disabled}
      />
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Button variant="ghost" size="sm" onClick={copy}>
      {copied ? <Check size={15} /> : <Copy size={15} />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function CheckList({ actions = [], completed = [], onToggle, disabled = false }) {
  if (!actions.length) return null;
  return (
    <ul className="checklist">
      {actions.map((action) => {
        const done = completed.includes(action.id);
        return (
          <li key={action.id} className={done ? 'is-done' : ''}>
            <input
              type="checkbox"
              id={`action-${action.id}`}
              checked={done}
              disabled={disabled}
              onChange={(event) => onToggle?.(action.id, event.target.checked)}
            />
            <div>
              <label htmlFor={`action-${action.id}`}>
                {action.title}
                {action.priority === 'high' ? <span className="priority">Priority</span> : null}
              </label>
              <p>{action.detail}</p>
              {action.link ? (
                <a href={action.link} target="_blank" rel="noreferrer noopener">
                  Open official reporting site
                </a>
              ) : null}
              {done ? <span className="self-report">Marked done by you — not independently verified</span> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
