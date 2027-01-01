# Architecture Overview

- **Purpose**: Describe the runtime topology, deployment modes, entry points, request pipeline, and directory layout verified in code.
- **Last verified against code**: 2027-01-01
- **Source files described**: `package.json`, `vercel.json`, `server.js`, `api/index.js`, `vite.config.js`, `backend/app.js`, `backend/db/database.js`, `src/App.jsx`, `src/main.jsx`, `src/config/api.js`, `backend/store.js`, `scripts/report-media.js`

---

## 1. High-Level Topology

```text
                        ┌────────────────────────────────────┐
                        │     Browser (React 18 + Vite)      │
                        │  VITE_APP_MODE: portfolio | admin  │
                        │  or both (local/unified)           │
                        └────────────────┬───────────────────┘
                                         │ HTTPS / JSON / multipart
                                         │ (optional VITE_API_BASE_URL)
                                         ▼
                        ┌────────────────────────────────────┐
                        │   Vercel Edge / CDN Cache Layer    │
                        │  Static assets (dist/) + Headers   │
                        │  /api/* rewrite -> api/index.js    │
                        └────────────────┬───────────────────┘
                                         │
                                         ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                     Express 5 App (backend/app.js)                         │
│  trust proxy -> CORS -> Vercel 4MB JSON/base64 413 guard -> /certificates  │
│  -> globalApiLimiter -> Cache-Control policy -> route limiters & routers   │
└───┬────────────────────┬────────────────────┬────────────────────┬─────────┘
    │                    │                    │                    │
    ▼                    ▼                    ▼                    ▼
MongoDB Atlas       Cloudinary v2        Formspree HTTPS     GitHub API
(native driver v7   (portfolio/certs,    (contact email      (proxied &
global._mongoShared portfolio/resume)    forwarder, 10s      cached 5m on
maxPoolSize: 3)                          timeout)            Vercel / 60s
+ local JSON fallback                                        local)
```

---

## 2. Entry Points

| Environment | Entry File | Behavior |
|---|---|---|
| Local dev (`npm run dev`) | `server.js:1-77` | Loads local `.env` (zero-dependency loader, lines `9-37`, never overrides existing `process.env`). Mounts Vite dev middleware in `middlewareMode: true` (`server.js:44-52`) inside `app`. Listens on `0.0.0.0:${PORT \|\| 3000}`. |
| Standalone Node prod (`npm start`) | `server.js:52-64` | With `NODE_ENV=production`, serves `dist/` as static files and falls back unmatched routes to `dist/index.html`. |
| Vercel Serverless | `api/index.js:1-9` | Wraps `app` from `backend/app.js`. Prepends `/api` to `req.url` if missing so Express routers match Vercel rewrites. Configured with `maxDuration: 30` and `excludeFiles` in `vercel.json:6-11`. |
| Frontend SPA | `src/main.jsx:1-10` -> `src/App.jsx:19-100` | Mounts React `StrictMode`, resolves `VITE_APP_MODE`, wraps view in `<PortfolioProvider isAdminView={currentView === 'admin'}>`. |
| Media audit CLI (`npm run report:media`) | `scripts/report-media.js:1-123` | Read-only Node script scanning `certifications` and `profile` in Atlas (if `MONGODB_URI` is remote) or `data-storage/` JSON for legacy `data:` or `/certificates/` links. |

Note: `vite.config.js:1-10` configures `@vitejs/plugin-react` and dev host/port `0.0.0.0:3000`. Express is never mounted inside `vite.config.js`.

---

## 3. Express Middleware Pipeline (`backend/app.js`)

Order matters. Requests to `app` pass through these layers in exact sequence:

1. `app.set('trust proxy', 1)` (`backend/app.js:26`) — trusts the first reverse proxy hop (Vercel/Render/Railway/Nginx) so `req.ip` and rate limiting work behind proxies.
2. `cors()` (`backend/app.js:52`) — default permissive CORS allowing split Portfolio/Admin origins to call the API.
3. **Vercel pre-parser 413 guard** (`backend/app.js:55-71`) — active only when `process.env.VERCEL` is truthy. Rejects `application/json` requests whose `Content-Length > 4 MB` with HTTP `413` (`code: 'BASE64_PAYLOAD_TOO_LARGE'`). Skips `multipart/form-data` so `multer` can stream uploads to Cloudinary.
4. Body parsers (`backend/app.js:73-74`): `express.json` and `express.urlencoded` limited to `4mb` on Vercel, `25mb` locally.
5. **Vercel post-parser base64 guard** (`backend/app.js:77-93`) — recursively scans JSON bodies (`measureBase64Payload`, max depth `6`). Rejects any single `data:...;base64,...` field `> 3 MB` or combined base64 payload `> 3.5 MB` with HTTP `413`.
6. `/certificates` alias & static middleware (`backend/app.js:96-126`) — maps legacy filename `cert_1794402839759_c8srr.pdf` to `tcs-ai-hackathon.pdf` when present on disk, honors `?download=1&filename=...` with `Content-Disposition: attachment`, and serves `public/certificates` with `maxAge: '1d'`.
7. `globalApiLimiter` on `/api` (`backend/app.js:129`) — `5000 / 15 min` per IP, skips `GET`, `/health`, `/portfolio`, `/stats`.
8. `Cache-Control` middleware on `/api` (`backend/app.js:132-161`) — sets CDN headers for `GET`/`HEAD` requests (details in [`REALTIME_SYNC_AND_CACHING.md`](REALTIME_SYNC_AND_CACHING.md)).
9. Route-specific rate limiters & routers (`backend/app.js:164-178`):
   - `/api/contact`: `contactRateLimiter` runs **only** when `req.method === 'POST' && req.path === '/'`, then `contactRouter`.
   - `/api/auth`: `authRateLimiter` then `authRouter`.
   - `/api/analytics/track`: `analyticsRateLimiter`.
   - `/api/mongo/connect`: `authRateLimiter`.
   - `/api/github`: `githubRouter`.
   - `/api`: `portfolioRouter`, then `statsRouter`.
   - `/api/audit-logs`: `auditLogsRouter`.
10. `GET /api` (`backend/app.js:181-211`) — service metadata, rate-limiting summary, and short endpoint list.
11. `/api` JSON 404 handler (`backend/app.js:214-219`) — returns `{ success: false, error: 'API route not found: ...' }`.
12. Error handler (`backend/app.js:222-241`) — converts `entity.too.large` / status `413` to JSON `PAYLOAD_TOO_LARGE`, and JSON `SyntaxError` to HTTP `400` `INVALID_JSON`.

---

## 4. Deployment Modes

`src/App.jsx:10-38` reads `import.meta.env.VITE_APP_MODE` (default `'both'`):

- **Portfolio-only**: `'portfolio'`, `'frontend'`, `'portfolio-frontend'`, `'portfolio-only'` — always renders `<PortfolioApp />`.
- **Admin-only**: `'admin'`, `'admin-frontend'`, `'admin-only'` — always renders `<AdminApp />`. "View Live Portfolio" redirects to `VITE_PORTFOLIO_PUBLIC_URL` when set (`src/App.jsx:80-89`).
- **Unified (`both`)**: Defaults to public portfolio; opens Admin when pathname is `/admin` or `/admin/*`, hash is `#admin`, query has `?view=admin`, or user presses `Ctrl+Shift+A` / `Alt+A` (`src/App.jsx:24-78`).

`src/config/api.js:5-17` resolves `VITE_API_BASE_URL` (trailing slashes stripped). If unset, API requests use same-origin `/api/*`. Any legacy `*.onrender.com` URL is automatically stripped/ignored.

---

## 5. Repository Layout (Key Paths)

| Path | Role |
|---|---|
| `api/index.js` | Vercel serverless wrapper around Express `app` |
| `backend/app.js` | Express configuration, middleware, router mounting |
| `backend/db/database.js` | Shared `MongoClient`, `MongoCollection`, `strictAtlas`, local JSON engine, `data_version` |
| `backend/models/index.js` | Model wrappers (`ProjectModel`, `CertificationModel`, `EducationModel`, `ExperienceModel`, `SkillModel`, `MessageModel`, `ProfileModel`, `UserModel`, `AuditLogModel`) |
| `backend/models/validators.js` | Validation and sanitization helpers |
| `backend/middleware/auth.js` | JWT HS256 create/verify, SHA-256 salted hashing, `authenticateAdmin`, `extractClientDeletedSet` |
| `backend/middleware/rateLimiter.js` | `express-rate-limit` definitions |
| `backend/routes/` | `portfolio.js`, `auth.js`, `contact.js`, `auditLogs.js`, `github.js`, `stats.js` |
| `backend/services/` | `cloudinaryService.js`, `auditLogger.js` |
| `backend/store.js` | **Unreferenced legacy demo store** (no imports anywhere in `backend/`, `src/`, `api/`, or `server.js`) |
| `data-storage/` | Local JSON persistence files (gitignored; excluded from Vercel serverless bundle) |
| `public/` | Static assets (`images/`, `certificates/`, `favicon.svg`, `pdf.worker*.min.mjs`, `vendor/`, `assets/`) |
| `scripts/report-media.js` | Read-only audit script for legacy `data:` / `/certificates/` URLs |
| `src/portfolio-frontend/` | Active public portfolio SPA and components |
| `src/admin-frontend/` | Active admin CMS SPA and components (`PasswordInput.jsx`, `AdminAuditLogs.jsx`, etc.) |
| `src/components/` | **Unreferenced legacy component copy** (not imported by `src/App.jsx`, `src/portfolio-frontend/`, or `src/admin-frontend/`) |
| `src/context/PortfolioBackendContext.jsx` | Central React context for state, caching, auth, version sync, and API mutations |
| `src/hooks/useDataVersionSync.js` | Visibility- and idle-aware `/api/version` polling hook |
| `src/config/api.js` | `API_BASE_URL`, `buildApiUrl`, `apiFetch` |
| `src/firebase.js` | Optional Firebase Web SDK init for Admin Google Sign-In |
| `server.js` | Local dev / standalone Node production server |
| `vercel.json` | Vercel build, serverless function settings, headers, and rewrites |
| `docs/` | Technical documentation (start at [`INDEX.md`](INDEX.md)) |
