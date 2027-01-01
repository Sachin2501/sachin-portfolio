# Realtime Sync & Caching

- **Purpose**: Explain version-based polling (`GET /api/version` + `useDataVersionSync`), localhost-only SSE (`204` on Vercel), CDN `Cache-Control` headers, and GitHub proxy caching.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/app.js`, `backend/db/database.js`, `backend/routes/portfolio.js`, `backend/routes/github.js`, `src/hooks/useDataVersionSync.js`, `src/context/PortfolioBackendContext.jsx`, `vercel.json`

---

## 1. Sync Strategy: Serverless Version Polling vs Local SSE

| Environment | Transport | Server Behavior | Client Behavior |
|---|---|---|---|
| **Production (Vercel)** | `GET /api/version` polling | `GET /api/realtime/stream` returns **`204 No Content`** (`portfolio.js:123-125`). `getDataVersion()` caches `meta/data_version` for 3 seconds (`database.js:1800`). | `useDataVersionSync` polls every **60s** (public) or **30s** (admin) (`PortfolioBackendContext.jsx:1130-1131`). Does **not** open `EventSource`. |
| **Local dev (`localhost`)** | SSE + `GET /api/version` | `GET /api/realtime/stream` opens `text/event-stream` fed by `realtimeBus` with 15s heartbeats (`portfolio.js:127-159`). | `PortfolioBackendContext.jsx:1148-1149` opens `EventSource('/api/realtime/stream')` only when `isLocalDev` is true. |

---

## 2. `useDataVersionSync` Hook (`src/hooks/useDataVersionSync.js`)

Designed to minimize Vercel function invocations and MongoDB Atlas reads:

- **Idle timeout**: `IDLE_TIMEOUT_MS = 5 * 60 * 1000` (5 minutes, `line 4`). Listens passively to `mousemove`, `keydown`, `scroll`, `touchstart`, and `click` (`line 5`). Shared across subscribers (`lines 11-63`).
- **Visibility gating**: Pauses timers and aborts in-flight requests when `document.visibilityState !== 'visible'`. Immediately checks `/api/version` when the tab becomes visible again (`lines 187-202`).
- **Idle resume**: Pauses after 5 minutes of inactivity; checks immediately when user interacts again (`lines 204-209`).
- **Error backoff** (`lines 105-109`):
  - On consecutive failures: `intervalMs * 2^min(errorCount, 4)`, capped at `Math.max(intervalMs * 8, 120000)` ms.
  - Resets `errorCount` to `0` on next successful response (`line 152`).
- **Initial fallback** (`lines 171-178`): If `triggerOnInitial` is true and `/api/version` fails on the first check, still triggers `onChange(null)` so initial page load is not blocked.
- **Version change handling**: Calls `onChange(nextVersion)` whenever `String(nextVersion) !== String(prevVersion)` (`lines 161-165`).

Note: Admin mutations in `PortfolioBackendContext.jsx` also refetch immediately with `?sync=1` so the acting admin sees updates without waiting for the next poll.

---

## 3. CDN & Browser `Cache-Control` Matrix

Configured across `backend/app.js:132-161`, `backend/routes/portfolio.js:185, 355-394`, `backend/routes/contact.js:21, 158`, `backend/routes/auditLogs.js:34, 106`, and `vercel.json:12-31`:

| Route / Asset | `Cache-Control` Header | Condition / Source |
|---|---|---|
| `/assets/*` (Vite hashed bundles) | `public, max-age=31536000, immutable` | `vercel.json:14-20` |
| `/certificates/*`, `/images/*` (Vercel static) | `public, max-age=86400, stale-while-revalidate=604800` | `vercel.json:23-29` |
| `/certificates/*` (Express static) | `maxAge: '1d'` (`etag`, `lastModified`) | `backend/app.js:119-126` |
| `GET /api/profile/media/:field` (binary `data:`) | `public, max-age=31536000, immutable` | `portfolio.js:185` |
| `GET /api/portfolio?v=<version>` | `public, s-maxage=3600, stale-while-revalidate=86400` | Public only (no auth/sync query), `portfolio.js:390-391` |
| `GET /api/portfolio` (no `v`) | `public, s-maxage=30, stale-while-revalidate=120` | Public only, `portfolio.js:393` |
| `GET /api/version` | `public, s-maxage=30, stale-while-revalidate=60` | No `Authorization` header, `portfolio.js:359` |
| `GET /api/github/*` | `public, s-maxage=300, stale-while-revalidate=3600` | No bypass query/auth, `app.js:150-151` |
| `GET /api/{projects,certifications,education,experience,skills,profile,seo}` | `public, s-maxage=60, stale-while-revalidate=300` | No bypass query/auth, `app.js:152-155` |
| Any `GET /api/*` with `Authorization` header or `?sync` / `fresh` / `refresh` / `revalidate` (not `'0'`/`'false'`) | `private, no-store` | `app.js:138-147` |
| `GET /api/contact/messages`, `/email-status` | `no-store, no-cache, must-revalidate, proxy-revalidate` | `contact.js:21, 158` |
| `GET /api/audit-logs`, `/stats` | `no-store, no-cache, must-revalidate, proxy-revalidate` | `auditLogs.js:34, 106` |
| All other `GET /api/*` (`/health`, `/stats`, `/auth/me`, `/resume`, etc.) | `private, no-store` | `app.js:156-158` |

---

## 4. GitHub Proxy Caching (`backend/routes/github.js`)

- **Server memory TTL** (`line 16`): `5 minutes` on Vercel (`process.env.VERCEL`), `60 seconds` locally.
- **Minimum refresh gap** (`line 17`): `30 seconds` — prevents `?refresh=1` or `POST /api/github/revalidate` from hammering the GitHub API repeatedly.
- **Auth token**: Uses optional `GITHUB_TOKEN` as `Bearer` header (`lines 144-145`) to raise upstream GitHub API rate limits.
- **Disk cache**: Reads/writes `data-storage/github_cache.json` (`line 12`) when writable locally; skipped on Vercel (`line 118`), where `data-storage/**` is excluded via `vercel.json:9`.
- **Error fallback**: If an upstream GitHub request fails, returns the last cached payload with `{ cached: true, isRateLimited: false }` when available (`lines 606-609, 636-644`).
- **Frontend fallback**: `src/portfolio-frontend/components/GitHubContributions.jsx:128, 399` includes a direct client-side fallback if `/api/github/:username` fails, and imports `isUserIdle` / `subscribeUserIdleResume` from `useDataVersionSync.js`.

---

## 5. Browser Caching (`PortfolioBackendContext.jsx`)

- Cached snapshot stored in `localStorage` under `portfolio_live_db_snapshot_v10` (older `v3`–`v9` keys are actively removed on boot, `lines 500-507`).
- Session-deleted IDs tracked in `sessionStorage` under `portfolio_session_deleted_ids_v1` (`lines 23, 347, 377`) and sent via `X-Deleted-Ids` header (`lines 48, 58`).
- Cross-tab pulse key: `portfolio_realtime_pulse` in `localStorage` (`line 66`).
- Auth keys in `localStorage`: `portfolio_admin_token`, `portfolio_admin_user`, `portfolio_admin_logged_out`. (Legacy `portfolio_master_admin` and `master_bypass_session_active` tokens are cleared on init, `lines 286-289`.)
