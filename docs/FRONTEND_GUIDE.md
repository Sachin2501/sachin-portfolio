# Frontend Guide

- **Purpose**: Document the React 18 frontend architecture, mode routing, central context, public sections, admin tabs, `PasswordInput`, error handling, and legacy files.
- **Last verified against code**: 2027-01-01
- **Source files described**: `src/main.jsx`, `src/App.jsx`, `src/config/api.js`, `src/context/PortfolioBackendContext.jsx`, `src/portfolio-frontend/PortfolioApp.jsx`, `src/admin-frontend/AdminApp.jsx`, `src/admin-frontend/components/AdminSidebar.jsx`, `src/admin-frontend/components/PasswordInput.jsx`, `src/firebase.js`

---

## 1. App Entry & Mode Routing (`src/App.jsx`)

- `src/main.jsx:6-10` renders `<App />` inside `<React.StrictMode>` with `src/index.css`.
- `VITE_APP_MODE` (`src/App.jsx:10-38`, default `'both'`):
  - **Portfolio mode** (`portfolio`, `frontend`, `portfolio-frontend`, `portfolio-only`): always renders `<PortfolioApp />`.
  - **Admin mode** (`admin`, `admin-frontend`, `admin-only`): always renders `<AdminApp onNavigateToFrontend={...} />`. Clicking "View Live Portfolio" redirects to `VITE_PORTFOLIO_PUBLIC_URL` if set (`lines 82-85`).
  - **Unified (`both`)**: opens Admin via `/admin`, `/admin/*`, `#admin`, `?view=admin`, or keyboard toggle `Ctrl+Shift+A` / `Alt+A` (`lines 24-78`).

---

## 2. API Client Helper (`src/config/api.js`)

- `API_BASE_URL` reads `import.meta.env.VITE_API_BASE_URL` (trimmed, trailing slashes removed).
- Automatically ignores legacy `*.onrender.com` origins (`lines 6, 11`).
- `buildApiUrl(endpoint)` prefixes relative paths with `API_BASE_URL` if set, otherwise returns same-origin `/api/...`.
- `apiFetch(endpoint, options)` wraps native `fetch(buildApiUrl(endpoint), options)`.

---

## 3. Public Portfolio (`src/portfolio-frontend/PortfolioApp.jsx`)

Renders 9 tracked sections (`lines 90-103`) separated by `<WaveDivider />` components, plus `<Navbar />`, `<Footer />`, `<SideDotNav />`, `<QuickContact />`, `<BackToTop />`, `<ScrollProgressBar />`, `<CertificateModal />`, and `<ResumeModal />`:

1. `home` (`Hero`)
2. `about` (`About` — triggers resume modal)
3. `experience` (`Experience` — triggers certificate modal)
4. `education` (`Education`)
5. `certifications` (`Certifications` — triggers certificate modal)
6. `skills` (`Skills`)
7. `projects` (`Projects`)
8. `github-contributions` (`GitHubContributions`)
9. `contact` (`Contact`)

**Session analytics** (`lines 60-88`): Sends `POST /api/analytics/track` with `{ event: 'pageview', section: 'portfolio' }` at most once per browser session (guarded by `sessionStorage` key `portfolio_analytics_tracked`), preferring `navigator.sendBeacon`.

**Active components folder**: `src/portfolio-frontend/components/` (20 files, including `PdfCanvasViewer.jsx`).

---

## 4. Admin Control Panel (`src/admin-frontend/`)

### Navigation Tabs (`AdminSidebar.jsx:26-38`, `AdminApp.jsx:1559-3611`)

| Tab ID | Label | Purpose |
|---|---|---|
| `dashboard` | Dashboard & Metrics | Overview cards, quick links, recent items |
| `projects` | Projects (`count`) | Project CRUD + link to SEO generator |
| `experience` | Experience (`count`) | Work experience CRUD |
| `audit-logs` | Audit Trail (`count`) | `AdminAuditLogs.jsx` — filters, stats, delete/clear |
| `seo-generator` | SEO & Social Meta | `ProjectSeoGeneratorTab.jsx` |
| `certifications` | Certifications (`count`) | Link-only / Cloudinary upload CRUD (`FileUploadZone.jsx`) |
| `education` | Education (`count`) | Education CRUD |
| `skills` | Skills (`count`) | Skills CRUD |
| `photos` | Photos & Profile | Hero/about/logo images, profile info, Resume upload |
| `messages` | Inquiries (`count`) | Contact inbox: read, mark read, delete, clear |
| `mongodb` | MongoDB & API Monitor | `MongoInspectorTab.jsx` — health & `POST /api/mongo/connect` |

Sidebar footer includes **Seed Database Defaults** (`handleSeedAll`).

### `PasswordInput` (`src/admin-frontend/components/PasswordInput.jsx`)

Reusable drop-in `<input>` replacement used across all password/passcode/recovery-key fields in `AdminAuthModal.jsx`:
- Forwards all native props and merges `ref` (`lines 38-48`).
- Uses `onPointerDown={(e) => e.preventDefault()}` + single `onClick` toggle so mouse, touch, pen, and keyboard (`Enter`/`Space`) work without closing mobile keyboards or double-toggling (`lines 115-141`).
- Saves and restores `selectionStart`, `selectionEnd`, and `selectionDirection` inside `useLayoutEffect` across `password` ↔ `text` switches (`lines 51-64`).
- Announces visibility changes via `role="status" aria-live="polite"` (`lines 178-180`).
- Auto-hides when disabled, on form `submit`, on `visibilitychange` (`hidden`), and on `pagehide` (`lines 66-113`).
- Styled in `admin.css` with 44×44 touch targets, 16px mobile font-size (avoids iOS zoom), native icon suppression, and dark/light theme support (`UNVERIFIED`: `admin.css` line rules not re-read in this pass).

### Other Admin Components (`src/admin-frontend/components/`)
`AdminAuditLogs.jsx`, `AdminAuthModal.jsx`, `AdminMobileNav.jsx`, `AdminSidebar.jsx`, `AdminTopBar.jsx`, `FileUploadZone.jsx`, `MongoInspectorTab.jsx`, `PasswordInput.jsx`, `ProjectSeoGeneratorTab.jsx`.

---

## 5. Central State (`src/context/PortfolioBackendContext.jsx`)

- Single `<PortfolioProvider isAdminView={...}>` manages auth tokens, cached snapshot (`portfolio_live_db_snapshot_v10`), CRUD handlers, audit log state/stats, and contact inbox actions.
- Uses `useDataVersionSync` (`intervalMs: isAdminView ? 30000 : 60000`, `lines 1130-1131`).
- Opens `EventSource('/api/realtime/stream')` **only** during local dev (`lines 1148-1149`).
- Uses server-computed `auditStats` directly and does **not** optimistically delete or tombstone `auditLogs` when deleting/clearing messages.
- Surfaces backend errors (including HTTP `503` Atlas write failures and HTTP `400` `DATA_URL_REJECT_MESSAGE`) cleanly to the Admin UI rather than showing false success.

---

## 6. Legacy / Unused Frontend Files

- **`src/components/`** (20 files): Duplicate copy of portfolio components. Zero imports from `src/App.jsx`, `src/portfolio-frontend/`, or `src/admin-frontend/`. Do not confuse these with `src/portfolio-frontend/components/`.
- **`src/admin-frontend/AdminApp.jsx:40, 991`**: Still calls `renderPdfFirstPageToPng` when editing an experience certificate (legacy path outside Task 13 certifications/resume enforcement).
- **`src/firebase.js`**: Loaded only for optional Admin Google Sign-In; initializes Firebase only when `apiKey` and `projectId` are present (`line 28`). Firestore client log level is silenced (`line 23`). Contains a fallback hardcoded `<ADMIN_EMAIL>` at `line 48`.
