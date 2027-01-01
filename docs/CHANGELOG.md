# Changelog

- **Purpose**: Summarize major verified engineering milestones reflected in the current codebase state (derived from codebase inspection and recent completed tasks; git history not assumed).
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/app.js`, `backend/db/database.js`, `backend/models/index.js`, `backend/middleware/rateLimiter.js`, `backend/routes/contact.js`, `backend/routes/auditLogs.js`, `backend/routes/portfolio.js`, `backend/routes/stats.js`, `backend/services/auditLogger.js`, `backend/services/cloudinaryService.js`, `scripts/report-media.js`, `vercel.json`, `src/admin-frontend/components/PasswordInput.jsx`, `src/hooks/useDataVersionSync.js`, `src/context/PortfolioBackendContext.jsx`

---

## 2027-01-01 — Technical Documentation Set Added
- Added root [`../AGENTS.md`](../AGENTS.md) and 15 technical reference files under `docs/` (indexed at [`INDEX.md`](INDEX.md)).
- Left existing root [`../README.md`](../README.md) untouched.

## Recent Hardening & Feature Milestones Present in Current Code

### Audit Log Persistence & Real-Time Fixes
- Stopped deleting `audit_logs` entries when deleting or clearing contact messages (`backend/routes/contact.js`).
- Removed `messages__clearedAt` propagation (`backend/db/database.js`) and `msgDeletedSet` filtering over audit logs (`backend/routes/auditLogs.js`, `backend/routes/portfolio.js:427-441`).
- Awaited `recordAuditLog` on contact mark-read, delete, and clear operations (`backend/routes/contact.js:436, 461, 496`).
- Stripped PII (sender name, email, body) from `messages` snapshots in `sanitizeSnapshot()` (`backend/services/auditLogger.js:9-30`).
- Updated `PortfolioBackendContext.jsx` to use server `auditStats` directly, avoid optimistic/tombstone deletion of `auditLogs` on message removal, and refetch logs/stats when marking a message read.

### Link-Only Certificates & Resume (Task 13)
- Added `buildCloudinaryPdfPreviewUrl()` (`pg_1,f_jpg,q_auto,w_600`) in `backend/services/cloudinaryService.js:171-187`.
- Enforced `DATA_URL_REJECT_MESSAGE` (HTTP `400`) on `POST`/`PUT /api/certifications`, `POST`/`PUT /api/resume`, and `PUT /api/profile` link fields (keeping profile `heroImage`/`aboutImage`/`logoImage` supported).
- Removed base64 PDF thumbnail generation from `FileUploadZone.jsx` and `AdminApp.jsx:handleAddCert`, and stopped sending `data:` values in certificate `FormData`.
- Added read-only media audit script `scripts/report-media.js` and `npm run report:media`.

### Vercel Free-Tier Optimization & Rate-Limit Alignment
- Configured `functions["api/index.js"]` in `vercel.json:6-11` with `maxDuration: 30` and `excludeFiles` stripping `dist/`, `public/*` heavy assets, and `data-storage/`.
- Scoped `contactRateLimiter` (`10 / 1 hour`) strictly to `req.method === 'POST' && req.path === '/'` under `/api/contact` (`backend/app.js:164-169`).
- Aligned `/api` and `/api/health` rate-limiting descriptions and `globalApiLimiter` JSDoc (`5000 / 15 min` non-GET, `10 / 1 hour` contact, `25 / 15 min` auth, `300 / 1 min` analytics).
- Kept `GET /api/realtime/stream` returning `204` on Vercel and client polling gated by visibility + 5-minute idle timeout (`src/hooks/useDataVersionSync.js`).

### `strictAtlas` Admin & Contact Writes (Task 12)
- Extended `MongoCollection.insertOne`, `updateOne`, `deleteOne`, and `deleteMany` (`backend/db/database.js:1001-1542`) with `strictAtlas`: 8s readiness wait, single retry, memory + deleted-ID registry rollback, and HTTP `503` response on failure.
- Forwarded `options` through collection models in `backend/models/index.js` (except `AuditLogModel` delete methods and `UserModel`).
- Made `bumpDataVersion()` log warnings without failing the main request.
- Fixed frontend HTTP `503` propagation in `PortfolioBackendContext.jsx` and `AdminApp.jsx`.

### Admin `PasswordInput` Cross-Device Accessibility (Tasks 11 & 11B)
- Added reusable `PasswordInput` (`src/admin-frontend/components/PasswordInput.jsx`) with pointer-event focus retention (`onPointerDown` preventDefault), single `onClick` toggle, caret restoration across type switches, `aria-live` announcements, and auto-hide on submit/disable/background/pagehide.

### Contact + Formspree Diagnostics
- Awaited Atlas save, audit log, and Formspree forwarding (10s timeout) in `POST /api/contact`, with duplicate detection and email retry.
- Added admin-only `GET /api/contact/email-status` returning masked endpoint diagnostics.

### Earlier Architectural Baseline
- Shared `MongoClient` (`global._mongoShared`, `maxPoolSize: 3`).
- `meta/data_version` sync (`GET /api/version`, 3s cache, `ensureFresh`).
- CDN `Cache-Control` matrix and `4 MB` Vercel JSON/base64 `413` guards.
- Cloudinary upload/replace/rollback/delete lifecycle and legacy `/api/profile/media/:field` / `/api/certifications/:id/file(.pdf)` proxy routes.
- Removed bulk-upload and migrate features.
