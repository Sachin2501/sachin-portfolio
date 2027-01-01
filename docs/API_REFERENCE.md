# API Reference

- **Purpose**: Complete catalog of every HTTP endpoint registered in Express, cross-checked against all router files.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/app.js`, `backend/routes/stats.js`, `backend/routes/portfolio.js`, `backend/routes/contact.js`, `backend/routes/auditLogs.js`, `backend/routes/github.js`, `backend/routes/auth.js`, `backend/middleware/auth.js`, `backend/middleware/rateLimiter.js`

---

## 1. Conventions

- **Base URL**: `/api` (same-origin or `<VITE_API_BASE_URL>/api`).
- **Admin authentication**: Send `Authorization: Bearer <ADMIN_TOKEN>` (also accepts `x-admin-token` header or `?adminToken=` query param per `backend/middleware/auth.js:110-116`).
- **Client deleted-ID filter header**: Optional `X-Deleted-Ids: id1,id2` (`backend/middleware/auth.js:130-146`) applied on message, audit log, stats, and portfolio reads.
- **Standard error shape**: `{ "success": false, "error": "<message>" }`.
- **Atlas write failure (`strictAtlas`)**: HTTP `503` when MongoDB Atlas is configured and fails after retry + rollback.
- **Vercel oversized JSON/base64**: HTTP `413` (`code: 'BASE64_PAYLOAD_TOO_LARGE'` or `'PAYLOAD_TOO_LARGE'`).
- **Rate limits**: See [`AUTH_AND_SECURITY.md`](AUTH_AND_SECURITY.md#4-rate-limiting).

---

## 2. Root & Static Endpoints (`backend/app.js`)

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api` (`app.js:181`) | Public | Returns API metadata, active rate-limiting policy strings, version `'2.1.0'`, and partial `documentation` map (note: `documentation.auth` only lists `POST /api/auth/verify`). |
| `GET` | `/certificates/*` (`app.js:96,119`) | Public | Serves `public/certificates` (`maxAge: '1d'`). Aliases `cert_1794402839759_c8srr.pdf` to `tcs-ai-hackathon.pdf` if missing. Supports `?download=1&filename=<name>`. |
| `*` | `/api/*` unmatched (`app.js:214`) | Public | Returns HTTP `404` `{ success: false, error: "API route not found: ..." }`. |

---

## 3. Health, Stats & Analytics (`backend/routes/stats.js`)

| Method | Path | Auth | Rate Limit | Response / Notes |
|---|---|---|---|---|
| `GET` | `/api/health` (`stats.js:8`) | Public | Global (skipped on GET) | Returns `{ status: 'healthy', runtime, language, framework, environment, serverUptimeSeconds, rateLimiting, database, timestamp }`. Rate limit text matches real code (`5000 / 15 min (non-GET)`, `10 / 1 hour`, `25 / 15 min`). |
| `GET` | `/api/stats` (`stats.js:30`) | Public (admin unlocks messages) | Global (skipped on GET) | Returns `{ success, runtime, databaseType, serverUptimeSeconds, pageViews, inquiriesCount, unreadInquiries, counts, lastSync }`. `inquiriesCount`, `unreadInquiries`, and `counts.messages` return `0` when unauthenticated. |
| `POST` | `/api/analytics/track` (`stats.js:93`) | Public | `analyticsRateLimiter` (`300 / 1m`) | Body: `{ event?: string }` (default `'pageview'`). Atomically increments `analytics` doc `id: 'stats'` `pageViews`. Returns `{ success: true, pageViews, event }` (falls back gracefully to `1542` with `fallback: true` on error). |

---

## 4. Sync, Realtime & Portfolio Payload (`backend/routes/portfolio.js`)

| Method | Path | Auth | Query Params / Notes |
|---|---|---|---|
| `GET` | `/api/realtime/stream` (`portfolio.js:121`) | Public | On Vercel (`process.env.VERCEL`), returns **`204 No Content`** immediately. Locally, opens `text/event-stream` SSE with 15s heartbeats fed by `realtimeBus`. |
| `GET` | `/api/version` (`portfolio.js:355`) | Public | Returns `{ success: true, v: <number> }`. `Cache-Control: public, s-maxage=30, stale-while-revalidate=60` (or `private, no-store` if `Authorization` header present). Backed by 3s server cache in `db.getDataVersion()`. |
| `GET` | `/api/portfolio` (`portfolio.js:369`) | Public (admin unlocks private data) | Supports `?light=1`, `?v=<version>`, and admin-only `?sync=1` / `force` / `fresh` / `refresh` / `revalidate`. Returns `{ success, status, endpoint, authenticatedAdmin, counts, data: { profile, projects, experience, skills, certifications, education, messages, auditLogs, auditStats }, timestamp }`. Admin callers additionally receive `runtime`, `uptimeSeconds`, `database`, active `messages`, top `150` `auditLogs`, and `auditStats`. Experience filters out `role === 'Senior Full Stack Engineer'` (`portfolio.js:443`). |

---

## 5. Portfolio CMS Resources (`backend/routes/portfolio.js`)

All write routes below pass `{ strictAtlas: true }`, write audit logs via `recordAuditLog(...)`, and return HTTP `503` on Atlas write failure.

### Projects

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/projects` (`portfolio.js:501`) | Public | Calls `db.ensureFresh(false)`. Returns `{ success: true, count, data }`. |
| `POST` | `/api/projects` (`portfolio.js:512`) | Admin | Creates project with `strictAtlas: true` and audit log. |
| `PUT` | `/api/projects/:id` (`portfolio.js:555`) | Admin | Updates project with `strictAtlas: true` and audit log. |
| `DELETE` | `/api/projects/:id` (`portfolio.js:734`) | Admin | Deletes project (tries `rawId`, `existing.id`, `existing._id`) with `strictAtlas: true` and audit log. |

### SEO

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/seo` (`portfolio.js:626`) | Public | Calls `db.ensureFresh(false)`. Returns project SEO metadata. |
| `PUT` | `/api/projects/:id/seo` (`portfolio.js:656`) | Admin | Updates project SEO fields with `strictAtlas: true` and audit log. |

### Certifications (Link-Only Cloudinary Media)

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/certifications` (`portfolio.js:768`) | Public | Returns `{ success: true, count, data }` mapped through `optimizeCertForWire`. |
| `GET` | `/api/certifications/:id/file.pdf` (`portfolio.js:780`) | Public | Legacy binary/redirect endpoint serving stored `data:` media or redirecting to remote URL. |
| `GET` | `/api/certifications/:id/file` (`portfolio.js:780`) | Public | Alias for `/file.pdf` (accepts `?field=image\|preview\|file\|fileUrl`). |
| `POST` | `/api/certifications` (`portfolio.js:826`) | Admin | Supports `multipart/form-data` (field `file`, PDF <= 10 MB or JPG/PNG/WEBP <= 5 MB) or JSON link. Rejects `data:` URLs with HTTP `400` (`DATA_URL_REJECT_MESSAGE`). Derives PDF preview via `buildCloudinaryPdfPreviewUrl`. |
| `PUT` | `/api/certifications/:id` (`portfolio.js:907`) | Admin | Replaces cert data and/or Cloudinary asset (uploads new before deleting old; rolls back new asset on DB failure). Rejects `data:` URLs with HTTP `400`. |
| `DELETE` | `/api/certifications/:id` (`portfolio.js:1037`) | Admin | Deletes Cloudinary asset (using stored `publicId` or `parseCloudinaryUrl`) and DB record with `strictAtlas: true`. |

### Education

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/education` (`portfolio.js:1118`) | Public | Calls `db.ensureFresh(false)`. |
| `POST` | `/api/education` (`portfolio.js:1128`) | Admin | Creates education record (`strictAtlas: true`). |
| `PUT` | `/api/education/:id` (`portfolio.js:1160`) | Admin | Updates education record (`strictAtlas: true`). |
| `DELETE` | `/api/education/:id` (`portfolio.js:1219`) | Admin | Deletes education record (`strictAtlas: true`). |

### Experience

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/experience` (`portfolio.js:1250`) | Public | Calls `db.ensureFresh(false)`. |
| `POST` | `/api/experience` (`portfolio.js:1265`) | Admin | Creates experience record (`strictAtlas: true`). |
| `PUT` | `/api/experience/:id` (`portfolio.js:1298`) | Admin | Updates experience record (`strictAtlas: true`). |
| `DELETE` | `/api/experience/:id` (`portfolio.js:1354`) | Admin | Deletes experience record (`strictAtlas: true`). |

### Skills

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/skills` (`portfolio.js:1385`) | Public | Calls `db.ensureFresh(false)`. |
| `POST` | `/api/skills` (`portfolio.js:1399`) | Admin | Creates skill (`strictAtlas: true`). |
| `PUT` | `/api/skills/:id` (`portfolio.js:1432`) | Admin | Updates skill (`strictAtlas: true`). |
| `DELETE` | `/api/skills/:id` (`portfolio.js:1497`) | Admin | Deletes skill (`strictAtlas: true`). |

### Profile & Profile Media

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/profile` (`portfolio.js:1528`) | Public | Returns `{ success: true, data: optimizeProfileForWire(profile) }`. |
| `PUT` | `/api/profile` (`portfolio.js:1538`) | Admin | Rejects `data:` URLs for `file`, `fileUrl`, `image`, `preview`, `link`, `resumeUrl` with HTTP `400`. Allows `heroImage`, `aboutImage`, `logoImage`. Strips self-referential `/api/profile/media/` URLs so stored data isn't overwritten. |
| `GET` | `/api/profile/media/:field` (`portfolio.js:164`) | Public | Allowed `:field`: `heroImage`, `aboutImage`, `logoImage`, `resumeUrl`. Streams decoded `data:` binary with `public, max-age=31536000, immutable`, or `302` redirects to remote/relative URL. |

### Resume (Single Active Item, Cloudinary)

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/resume` (`portfolio.js:1592`) | Public | Calls `db.ensureFresh(false)`. Returns active resume metadata from `optimizeProfileForWire(profile)`. |
| `POST` | `/api/resume` (`portfolio.js:1713`) | Admin | Handled by `handleSaveOrReplaceResume`. Accepts `multipart/form-data` (`file`) or JSON link. Rejects `data:` URLs with HTTP `400`. Uploads to `portfolio/resume`, deletes old asset after DB save, rolls back new asset on DB failure. |
| `PUT` | `/api/resume` (`portfolio.js:1714`) | Admin | Identical handler to `POST /api/resume`. |
| `DELETE` | `/api/resume` (`portfolio.js:1716`) | Admin | Deletes Cloudinary resume asset (if parseable/stored) and clears `resumeUrl`/`resume` fields in `profile` (`strictAtlas: true`). |

### MongoDB Connection Inspector

| Method | Path | Auth | Rate Limit | Notes |
|---|---|---|---|---|
| `POST` | `/api/mongo/connect` (`portfolio.js:1787`) | Admin | `authRateLimiter` (`25 / 15m`) | Body: `{ uri?: string }`. Calls `db.connectToRealMongo(uri)`. Returns `200` with `{ success, message, databaseName, isLiveAtlas, warning, database }` or `400` on failure. |

---

## 6. Contact & Admin Inbox (`backend/routes/contact.js`)

| Method | Path | Auth | Rate Limit | Notes |
|---|---|---|---|---|
| `POST` | `/api/contact` (`contact.js:264`) | Public | `contactRateLimiter` (`10 / 1h`, POST `/` only) | Body: `{ name, email, message, subject?, inquiryType?, emailAlreadySent?, skipEmail? }`. Deduplicates on identical email+subject+message (retries email if prior attempt failed). Saves to `messages` (`strictAtlas: true`), awaits `recordAuditLog`, awaits Formspree forward (10s timeout), updates `emailSent`/`emailError`. Returns `201` (or `200` with `deduplicated: true`). |
| `GET` | `/api/contact/messages` (`contact.js:19`) | Admin | Global (skipped on GET) | `no-store`. Force-reads from DB, filters server + client deleted IDs, sorts newest first. Returns `{ success, count, messages, data }`. |
| `GET` | `/api/contact/email-status` (`contact.js:157`) | Admin | Global (skipped on GET) | Safe diagnostic check for `FORMSPREE_ENDPOINT`. Returns `{ success, configured, valid, host, maskedEndpoint, error }`. Never exposes full form ID. |
| `PATCH` | `/api/contact/messages/:id/read` (`contact.js:454`) | Admin | Global | Marks `status: 'read'` and sets `readAt` (`strictAtlas: true`), awaits `recordAuditLog` (`UPDATE` on `messages`). Returns `404` if not found. |
| `PUT` | `/api/contact/messages/:id/read` (`contact.js:455`) | Admin | Global | Alias for `PATCH /api/contact/messages/:id/read`. |
| `POST` | `/api/contact/messages/clear` (`contact.js:481`) | Admin | Global | Deletes all messages (`strictAtlas: true`), preserves `audit_logs`, records `DELETE` audit log (`targetId: 'all'`, `metadata.operation: 'CLEAR_ALL'`). |
| `DELETE` | `/api/contact/messages` (`contact.js:482`) | Admin | Global | Alias for `POST /api/contact/messages/clear`. |
| `DELETE` | `/api/contact/messages/:id` (`contact.js:485`) | Admin | Global | Deletes message (`strictAtlas: true`), preserves `audit_logs`, records `DELETE` audit log. |

---

## 7. Audit Logs (`backend/routes/auditLogs.js`)

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/audit-logs` (`auditLogs.js:32`) | Admin | `no-store`. Query params: `collection`, `action`, `user`, `search`, `limit` (default `100`, clamped `1..500`). Returns `{ success, count, total, data }`. Filters only `auditLogs` deleted set + `X-Deleted-Ids` (never `messages` deleted set). |
| `GET` | `/api/audit-logs/stats` (`auditLogs.js:104`) | Admin | `no-store`. Returns `{ success: true, data: { total, byCollection, byAction, recent24h, admins, lastActivity } }`. |
| `DELETE` | `/api/audit-logs/:id` (`auditLogs.js:182`) | Admin | Deletes single audit log entry (tries `rawId`, `existing.id`, `existing._id`). Note: `AuditLogModel.findByIdAndDelete` does **not** currently forward `options` (`strictAtlas`). |
| `POST` | `/api/audit-logs/clear` (`auditLogs.js:212`) | Admin | Body: `{ collection?: string }`. Deletes matching audit logs (or all if omitted/`'all'`). Note: `AuditLogModel.deleteMany` does **not** currently forward `options` (`strictAtlas`). |

---

## 8. GitHub Proxy (`backend/routes/github.js`)

| Method | Path | Auth | Query / Body | Notes |
|---|---|---|---|---|
| `GET` | `/api/github/contributions` (`github.js:593`) | Public | `?username=` (default `'Sachin2501'`), `?refresh=1` / `revalidate=1` | Cached `5m` on Vercel (`60s` local), `30s` min gap on force refresh. CDN: `s-maxage=300, stale-while-revalidate=3600`. |
| `GET` | `/api/github/:username/contributions` (`github.js:652`) | Public | `?refresh=1` / `revalidate=1` | Same payload via path param `:username`. |
| `GET` | `/api/github/:username` (`github.js:676`) | Public | `?refresh=1` / `revalidate=1` | Same payload via path param `:username`. |
| `POST` | `/api/github/revalidate` (`github.js:617`) | Admin | `username` in body or query | Forces live GitHub refresh (subject to `30s` min gap) and returns `{ ...payload, revalidated: true }`. |
| `POST` | `/api/github/contributions/revalidate` (`github.js:618`) | Admin | `username` in body or query | Alias for `/api/github/revalidate`. |
| `POST` | `/api/github/:username/revalidate` (`github.js:618`) | Admin | `:username` param | Alias for `/api/github/revalidate`. |

---

## 9. Authentication (`backend/routes/auth.js`)

All `/api/auth/*` endpoints share `authRateLimiter` (`25 attempts / 15 min` per IP, `backend/app.js:170`).

| Method | Path | Auth | Body / Notes |
|---|---|---|---|
| `POST` | `/api/auth/register` (`auth.js:45`) | Disabled | Always returns HTTP `403` (single-admin rule). |
| `POST` | `/api/auth/login` (`auth.js:53`) | Public | Body: `{ identifier \| username \| email, password }`. Matches DB users via `verifyPassword` (salted SHA-256 or legacy bare SHA-256), or `ADMIN_INITIAL_PASSWORD` **only** when zero admin users exist in DB. Returns `{ success, message, token, user }`. |
| `GET` | `/api/auth/me` (`auth.js:136`) | Bearer JWT | Returns `{ success: true, user }` or HTTP `401`. |
| `POST` | `/api/auth/logout` (`auth.js:163`) | Bearer JWT (optional) | Removes token from in-memory `activeSessions` Map only. Always returns `{ success: true, message }`. |
| `POST` | `/api/auth/verify` (`auth.js:173`) | Public | Body: `{ passcode }`. Returns `403` if `ADMIN_PASSCODE` is unset. Compares via `safeEqual` and issues JWT on match. |
| `POST` | `/api/auth/change-password` (`auth.js:210`) | JWT or `currentPassword` | Body: `{ identifier?, currentPassword?, newPassword }`. Min 6 chars. Re-hashes with fresh 16-byte salt, returns rotated `token` and `user`. |
| `POST` | `/api/auth/reset-password` (`auth.js:341`) | Recovery key | Body: `{ identifier?, email?, recoveryKey, newPassword }`. Requires `ADMIN_RECOVERY_KEY` (or fallback `ADMIN_PASSCODE`, `auth.js:362`). Returns `403` if neither is configured. |

Example `POST /api/contact` request:

```json
{
  "name": "Alex Rivera",
  "email": "alex@example.com",
  "subject": "Backend Engineering Inquiry",
  "inquiryType": "General",
  "message": "Hello, I would like to discuss a project."
}
```

Example `201` response:

```json
{
  "success": true,
  "emailSent": true,
  "emailError": null,
  "message": "Message delivered to email and saved to MongoDB.",
  "entry": {
    "_id": "msg_1767225600000_ab12c",
    "id": "msg_1767225600000_ab12c",
    "name": "Alex Rivera",
    "email": "alex@example.com",
    "subject": "Backend Engineering Inquiry",
    "message": "Hello, I would like to discuss a project.",
    "inquiryType": "General",
    "emailSent": true,
    "emailError": null,
    "timestamp": "2027-01-01T00:00:00.000Z",
    "createdAt": "2027-01-01T00:00:00.000Z",
    "status": "unread"
  },
  "data": { "...": "same as entry" }
}
```
