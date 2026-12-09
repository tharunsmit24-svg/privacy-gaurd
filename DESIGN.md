# PrivacyGuard — Design System and UI Behaviour

A calm, editorial interface for a sensitive task. Deep burgundy carries authority and action; warm cream keeps long reading comfortable; ivory surfaces separate records; muted gold marks provenance and secondary emphasis. No neon hacker imagery, fake charts, gradients for decoration, or invented trust badges.

## Tokens (implemented in `src/style.css`)

| Token | Value | Use |
| --- | --- | --- |
| `--burgundy` | `#500F24` | Sidebar, primary actions, display headings |
| `--burgundy-hover` | `#76283F` | Hover and active navigation |
| `--cream` | `#F7F0E3` | Page canvas |
| `--paper` | `#FFFCF6` | Panels, forms, modals |
| `--ink` | `#30252A` | Body text |
| `--muted` | `#6C585D` | Supporting text (AA on cream) |
| `--line` / `--line-strong` | `#DFCFBE` / `#CDB9A4` | Borders and dividers |
| `--gold` / `--gold-ink` | `#B99A62` / `#7C5F2A` | Decorative gold; darker gold for small text |
| `--success` | `#28664B` | Verified, completed |
| `--warning` | `#946417` | Pending, partial, paused |
| `--danger` | `#A0293B` | Critical, failed, destructive actions |
| `--info` | `#3A5568` | Explanatory callouts |
| `--radius` | `14px` | Panels and cards |
| `--radius-sm` | `9px` | Inputs, buttons, list rows |

Typography: Iowan Old Style / Palatino / Georgia serif for display headings; Inter or the system sans stack for controls and body. Fonts are never fetched remotely. Base 15px, 1.55 line-height, 4px spacing rhythm, 44px minimum control height.

## Layout

- Desktop: 252px burgundy sidebar, sticky 68px top bar, cream workspace, 1320px maximum content width, 32px gutters.
- ≤1180px: two-column page layouts collapse to one column; stats become 2×2.
- ≤1000px: sidebar becomes an off-canvas drawer with backdrop; content gutters shrink.
- ≤860px: authentication becomes a single column with a compact burgundy header.
- ≤720px: single-column stats, wrapped filters, stacked rows, bottom-sheet modals, horizontally scrollable tables.
- `prefers-reduced-motion` removes transitions and animation.

## Components

`Button` (primary, secondary, ghost, danger; 44px/36px), `Field`, `Input`, `Textarea`, `Select`, `Panel`, `Badge`, `SeverityBadge`, `StatusBadge`, `DataClasses`, `StatCard`, `Callout`, `EmptyState`, `ErrorNotice`, `Spinner`, `Modal`, `Toggle`, `CheckList`, `CopyButton`.

Severity is always shown as a word plus an optional numeric score, never colour alone. Match confidence and observation status are separate badges. Gold is not used for small text on cream; `--gold-ink` is.

## Screens

- **Authentication** — split burgundy brand panel and cream form. Login, registration, recovery and reset. Show-password control, paste allowed, explicit limitations, no fake badges.
- **Overview** — database counts, latest check with per-provider status, priority findings, monitoring summary, recent activity. Onboarding offers a synthetic identity first.
- **Identities** — masked list with verification state, demo labels, add email/phone, resend/verify codes, synthetic exposure simulation, deletion warning.
- **Scanner** — identity selection, provider capabilities and disclosure, explicit consent checkbox, start button disabled until valid, polling of the real job, partial/failed states distinguished from no match, worker-not-running hint.
- **Findings** — search and filters, table of own findings, detail with match method, source reliability, rationales, protective checklist, explanation, removal eligibility or escalation guidance.
- **Removal centre** — grouped by approval, progress, verified and attention. Draft editor, approval bound to content, password reauthentication, timeline, receipt and verification evidence. Demo label on every case.
- **Assistant** — finding selector, suggested questions, guidance mode badge (AI vs standard), fallback reason, copyable checklist, limitations. AI consent is explicit and revocable.
- **Monitoring** — per-identity opt-in, cadence, last success, next planned check, pause reason, check-now, email delivery state.
- **Notifications** — persisted inbox, unread count, mark read/all, links to scoped records.
- **Settings** — account and email verification, password and session revocation, consent history with revoke, export, demo reset, deletion, system/provider status and limitations.

## Interaction rules

- Every mutation button has a loading state and a visible failure path. Disabled is used for invalid preconditions, not as decoration.
- External actions require explicit consent; removal requires reauthentication and an approval hash.
- Empty, loading, success, partial and failure states are distinct. The UI never shows fake progress or a fabricated safety score.
- Destructive actions use confirmation modals with explicit wording; account deletion also requires typing a phrase.
- Data is displayed as masked values; the raw identifier never reaches the browser.
- Notifications and guidance never contain leaked values.

## Accessibility

- Semantic landmarks (`aside`, `nav`, `main`, `header`, `footer`), skip link, visible gold focus ring.
- Labelled inputs, `aria-current` navigation, `role="dialog"` with `aria-modal`, Escape to close, labels on icon buttons.
- Live regions for loading status and form errors; tables have header cells and a minimum width with horizontal scroll.
- Status is communicated with text, not colour only.
- Target size: 44px primary controls, 36px compact controls.
- Not yet verified: automated axe/Lighthouse results, a screen-reader pass, 200% zoom and 360px mobile layout. These remain release-gate checks.
