# AGENTS.md — AI Agent & Developer Operating Guide

- **Purpose**: Provide concise, enforceable rules and orientation for AI coding agents and developers working in this repository.
- **Last verified against code**: 2027-01-01
- **Source files described**: `package.json`, `vercel.json`, `server.js`, `api/index.js`, `backend/app.js`, `backend/db/database.js`, `backend/models/index.js`, `backend/middleware/auth.js`, `backend/middleware/rateLimiter.js`, `backend/routes/*.js`, `backend/services/*.js`, `src/App.jsx`, `src/config/api.js`, `src/context/PortfolioBackendContext.jsx`, `src/hooks/useDataVersionSync.js`, `scripts/report-media.js`, `README.md`

---

## 1. Repository Orientation

This repository hosts a single codebase that builds a React 18 + Vite frontend (`dist/`) and an Express 5 backend (`backend/app.js`), deployable on Vercel Hobby (Free Tier) as either one unified app or two separate projects:

| Deployment | `VITE_APP_MODE` | Entry View | Backend |
|---|---|---|---|
| Public Portfolio | `portfolio` | `src/portfolio-frontend/PortfolioApp.jsx` | `/api/*` via `api/index.js` |
| Admin CMS | `admin` | `src/admin-frontend/AdminApp.jsx` | `/api/*` via `api/index.js` (or `VITE_API_BASE_URL`) |
| Unified / Local | `both` (default) | Both (`/` public, `/admin` or `#admin` or `Ctrl+Shift+A` / `Alt+A`) | `server.js` (Express + Vite middleware on port `3000`) |

Start with [`README.md`](README.md) for the project overview and quick start, then [`docs/INDEX.md`](docs/INDEX.md) for the full technical documentation index.

---

## 2. Hard Invariants (Do Not Break)

1. **Shared `MongoClient` with small pool** (`backend/db/database.js:108-149`):
   - Always reuse `global._mongoShared`. Never instantiate ad-hoc `MongoClient` objects inside routes.
   - Keep `maxPoolSize` small (`Number(process.env.MONGO_MAX_POOL_SIZE) || 3`) for MongoDB Atlas M0 free tier.
2. **`strictAtlas` writes on admin/contact mutations** (`backend/db/database.js:1001-1542`, `backend/routes/portfolio.js`, `backend/routes/contact.js`):
   - Pass `{ strictAtlas: true }` on create/update/delete calls so Atlas write failures retry once, roll back local memory and deleted-ID registry state, and return HTTP `503`. Never swallow Atlas write failures into fake HTTP `200`/`201` successes.
   - `bumpDataVersion()` (`backend/db/database.js:1761-1790`) logs warnings on failure and must never fail the main request.
3. **Authentication & authorization** (`backend/middleware/auth.js`):
   - Every write/admin route must keep `authenticateAdmin`.
   - `POST /api/auth/register` must remain disabled (`403`, single-admin rule, `backend/routes/auth.js:45-50`).
   - Do not weaken JWT verification, `safeEqual()` timing-safe comparisons, rate limiters, or CORS/body-size guards.
4. **Link-only certificates and resume** (`backend/routes/portfolio.js:59-71`, `839`, `923`, `1552`, `1630`):
   - Upload certificates and resume via `multipart/form-data` to Cloudinary (`portfolio/certificates`, `portfolio/resume`).
   - Reject `data:` URLs for certificate/resume link fields with HTTP `400` (`DATA_URL_REJECT_MESSAGE`).
   - Derive PDF previews via Cloudinary URL transformation (`buildCloudinaryPdfPreviewUrl` in `backend/services/cloudinaryService.js:171-187`), not base64 PNG uploads.
   - Upload replacement asset before deleting the old one; roll back new Cloudinary upload if DB save fails.
5. **Audit log independence & PII minimization** (`backend/routes/contact.js`, `backend/services/auditLogger.js:9-30`, `backend/db/database.js`):
   - Never delete `audit_logs` when deleting or clearing contact messages.
   - Keep `sanitizeSnapshot()` stripping PII (sender `name`, `email`, `message` body) when `collectionName === 'messages'`.
   - Always `await recordAuditLog(...)` on Vercel serverless so writes finish before the response returns.
6. **Vercel Hobby free-tier safety**:
   - `GET /api/realtime/stream` returns `204` when `process.env.VERCEL` is set (`backend/routes/portfolio.js:123-125`). Do not open `EventSource` in production.
   - Keep `useDataVersionSync` polling gated on `document.visibilityState === 'visible'` and 5-minute idle timeout (`src/hooks/useDataVersionSync.js:4-235`).
   - Keep `functions["api/index.js"].excludeFiles` and `maxDuration: 30` in `vercel.json:6-11`.
   - Wrap every `fs` write in `try/catch`; never write to `public/` or assume writable repo paths on Vercel.
   - Do not raise JSON/base64 body limits on Vercel above `4mb` (`backend/app.js:30-32, 73-93`).
7. **Rate limiting** (`backend/middleware/rateLimiter.js`, `backend/app.js:164-172`):
   - `globalApiLimiter`: `5000 / 15 min` (skips `GET`, `/health`, `/portfolio`, `/stats`).
   - `contactRateLimiter`: `10 / 1 hour`, applied **only** when `req.method === 'POST' && req.path === '/'` under `/api/contact`. Do not rate-limit admin inbox reads/updates/deletes with `contactRateLimiter`.
   - `authRateLimiter`: `25 / 15 min` on `/api/auth` and `/api/mongo/connect`.
   - `analyticsRateLimiter`: `300 / 1 min` on `/api/analytics/track`.
8. **Secrets & privacy**:
   - Never hardcode credentials, tokens, URIs, or real passwords in code, docs, or commits.
   - Never prefix backend secrets with `VITE_`.
   - Use placeholders (`<MONGODB_URI>`, `<JWT_SECRET>`, `<ADMIN_EMAIL>`) in documentation and examples.

---

## 3. Do Not Re-Introduce Removed Features

- Bulk certificate/portfolio upload UI or endpoints.
- Migration endpoints or buttons.
- Base64 storage for new certificate/resume records (except profile `heroImage`, `aboutImage`, `logoImage`, which remain supported on `PUT /api/profile`).
- `EventSource` / persistent SSE connections in Vercel production.
- Automatic deletion of `audit_logs` on message deletion/clear.
- `messages__clearedAt` propagation or `msgDeletedSet` filtering over `audit_logs`.

---

## 4. Verification Commands

Run these checks before finishing code changes:

```bash
npm run build         # Vite production bundle -> dist/
npm run lint          # TypeScript check (tsc --noEmit)
npm run report:media  # Read-only check for legacy data: or /certificates/ links
```

For backend syntax checks:

```bash
node --check server.js
node --check backend/app.js
node --check backend/db/database.js
```

Note: This repository has no automated unit/integration test runner configured in `package.json`. See [`docs/TESTING_AND_TROUBLESHOOTING.md`](docs/TESTING_AND_TROUBLESHOOTING.md) for manual smoke checks.

---

## 5. Key Files Quick Map

| Area | File(s) |
|---|---|
| Express app, CORS, 413 guard, CDN headers | `backend/app.js` |
| Local dev / standalone Node entry | `server.js` |
| Vercel serverless entry | `api/index.js`, `vercel.json` |
| MongoDB pool, fallback, `strictAtlas`, versioning | `backend/db/database.js` |
| Collection model wrappers | `backend/models/index.js` |
| Validators | `backend/models/validators.js` |
| Auth JWT, hashing, `authenticateAdmin` | `backend/middleware/auth.js`, `backend/routes/auth.js` |
| Rate limiters | `backend/middleware/rateLimiter.js` |
| Portfolio / CMS / media / resume / mongo-connect routes | `backend/routes/portfolio.js` |
| Contact form + Formspree + admin inbox | `backend/routes/contact.js` |
| Audit log routes + writer | `backend/routes/auditLogs.js`, `backend/services/auditLogger.js` |
| GitHub proxy + caching | `backend/routes/github.js` |
| Health, stats, analytics | `backend/routes/stats.js` |
| Cloudinary validation, upload, preview URL, delete | `backend/services/cloudinaryService.js` |
| Frontend API base URL resolver | `src/config/api.js` |
| Frontend state, auth, sync, mutations | `src/context/PortfolioBackendContext.jsx` |
| Visibility & idle-aware version poller | `src/hooks/useDataVersionSync.js` |
| Public portfolio UI | `src/portfolio-frontend/PortfolioApp.jsx` |
| Admin CMS UI & shared inputs | `src/admin-frontend/AdminApp.jsx`, `src/admin-frontend/components/PasswordInput.jsx` |
| Legacy/unused files (do not edit blindly) | `backend/store.js`, `src/components/*` |

---

## 6. Documentation Map

- Index: [`docs/INDEX.md`](docs/INDEX.md)
- Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- API Reference: [`docs/API_REFERENCE.md`](docs/API_REFERENCE.md)
- Data Models: [`docs/DATA_MODELS.md`](docs/DATA_MODELS.md)
- Database Layer: [`docs/DATABASE_LAYER.md`](docs/DATABASE_LAYER.md)
- Auth & Security: [`docs/AUTH_AND_SECURITY.md`](docs/AUTH_AND_SECURITY.md)
- Cloudinary & Media: [`docs/CLOUDINARY_AND_MEDIA.md`](docs/CLOUDINARY_AND_MEDIA.md)
- Realtime Sync & Caching: [`docs/REALTIME_SYNC_AND_CACHING.md`](docs/REALTIME_SYNC_AND_CACHING.md)
- Frontend Guide: [`docs/FRONTEND_GUIDE.md`](docs/FRONTEND_GUIDE.md)
- Contact & Audit Logs: [`docs/CONTACT_AND_AUDIT_LOGS.md`](docs/CONTACT_AND_AUDIT_LOGS.md)
- Environment Variables: [`docs/ENVIRONMENT_VARIABLES.md`](docs/ENVIRONMENT_VARIABLES.md)
- Deployment (Vercel): [`docs/DEPLOYMENT_VERCEL.md`](docs/DEPLOYMENT_VERCEL.md)
- How-To Guides: [`docs/HOW_TO_GUIDES.md`](docs/HOW_TO_GUIDES.md)
- Testing & Troubleshooting: [`docs/TESTING_AND_TROUBLESHOOTING.md`](docs/TESTING_AND_TROUBLESHOOTING.md)
- Decisions & Known Issues: [`docs/DECISIONS_AND_KNOWN_ISSUES.md`](docs/DECISIONS_AND_KNOWN_ISSUES.md)
- Changelog: [`docs/CHANGELOG.md`](docs/CHANGELOG.md)
