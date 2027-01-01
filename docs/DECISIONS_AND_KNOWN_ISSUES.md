# Architecture Decisions, Known Issues & `UNVERIFIED` Items

- **Purpose**: Record key architectural decisions, removed features, confirmed bugs/mismatches/technical debt found while verifying the code, and items marked `UNVERIFIED`.
- **Last verified against code**: 2027-01-01
- **Source files described**: Entire repository audit (see individual citations below)

---

## 1. Key Architectural Decisions

1. **Single repository, two Vercel projects**: Controlled by `VITE_APP_MODE` (`portfolio` | `admin` | `both`) so both apps share components, validators, models, and backend code without repo duplication.
2. **Global shared `MongoClient` with `maxPoolSize: 3`** (`backend/db/database.js:108-149`): Protects Atlas M0 free tier from connection exhaustion across serverless cold starts.
3. **`strictAtlas` writes with rollback and HTTP `503`**: Admin and contact mutations refuse to pretend a write succeeded when Atlas is configured and unreachable.
4. **Version-based polling instead of SSE on Vercel**: `GET /api/realtime/stream` returns `204` on Vercel; `useDataVersionSync` polls `GET /api/version` only when the tab is visible and active (5m idle cutoff).
5. **Link-only certificates & resume (Task 13)**: Rejects `data:` base64 payloads on certifications/resume/profile link fields; derives PDF thumbnails via Cloudinary URL transformation (`pg_1,f_jpg,q_auto,w_600`).
6. **Independent, PII-minimized audit logs**: Audit trail entries survive contact message deletion/clearing. `sanitizeSnapshot()` strips sender name, email, and message body from `messages` diffs.
7. **Synchronous contact email forwarding**: `POST /api/contact` awaits Atlas write, audit log write, and Formspree forwarding before returning so Vercel serverless doesn't kill outbound fetches.

---

## 2. Intentionally Removed Features

- Bulk upload UI/endpoints.
- Migration UI/endpoints.
- `EventSource` SSE connections in Vercel production.
- Base64 PDF thumbnail generation for certifications/resume (`FileUploadZone.jsx`, `AdminApp.jsx:handleAddCert`).
- Automatic deletion/suppression of `audit_logs` when deleting/clearing messages (`messages__clearedAt`, `msgDeletedSet` filtering).
- Open admin registration (`POST /api/auth/register` returns `403`).

---

## 3. Confirmed Mismatches, Stale Code & Technical Debt

| Area | Finding | Citation |
|---|---|---|
| **Auth docs / env naming** | Comment on `POST /api/auth/login` says `env ADMIN_PASSWORD`, but line 77 reads `ADMIN_INITIAL_PASSWORD`. Meanwhile `backend/db/database.js:1707-1708` reads undocumented legacy fallback `ADMIN_PASSWORD`. | `backend/routes/auth.js:52, 77`, `backend/db/database.js:1707-1708` |
| **Recovery key fallback** | `POST /api/auth/reset-password` accepts `ADMIN_RECOVERY_KEY \|\| ADMIN_PASSCODE`, so enabling passcode login unintentionally enables password reset with the same secret. | `backend/routes/auth.js:362` |
| **Hardcoded fallback admin email** | Default `<ADMIN_EMAIL>` string appears in 4 source files when env var is unset. | `backend/routes/auth.js:15`, `backend/db/database.js:1723`, `backend/services/auditLogger.js:70`, `src/firebase.js:48` |
| **Audit log `targetTitle` PII** | `sanitizeSnapshot()` strips sender name/email/body from `diff`, **but** `targetTitle` in `contact.js` still stores `${cleanName} — ${cleanSubject}` (sender name). | `backend/routes/contact.js:378, 441, 502` |
| **AuditLogModel delete options** | `AuditLogModel.findByIdAndDelete` and `deleteMany` do not forward `options`, so audit deletions do not use `strictAtlas: true`. | `backend/models/index.js:143-144` |
| **UserModel options** | `UserModel` methods do not forward `options` for `strictAtlas`. | `backend/models/index.js:128-136` |
| **Query-string admin token** | `getAuthenticatedAdmin` accepts `?adminToken=` query params in addition to headers (risk of leaking tokens in logs). | `backend/middleware/auth.js:114-116` |
| **Stateless logout gap** | `POST /api/auth/logout` deletes from in-memory `activeSessions` Map, which does not invalidate JWTs on other serverless instances. | `backend/routes/auth.js:163-170`, `backend/middleware/auth.js:64-103` |
| **`/api` metadata incomplete** | `GET /api` `documentation.auth` lists only `POST /api/auth/verify` (omits `/login`, `/me`, `/logout`, `/change-password`, `/reset-password`). | `backend/app.js:208` |
| **Misleading inline comment** | Comment above `optimizeCertForWire` loop says `~100 KB`, while `MAX_CERT_DATA_URL_BYTES` is `50 * 1024` (50 KB). | `backend/routes/portfolio.js:208, 252` |
| **Hardcoded experience filter** | `GET /api/portfolio` filters out `e.role !== 'Senior Full Stack Engineer'`, while `GET /api/experience` does not. | `backend/routes/portfolio.js:443` |
| **Legacy experience PDF thumbnail** | `AdminApp.jsx` still calls `renderPdfFirstPageToPng` when editing an **experience** certificate (outside Task 13 scope). | `src/admin-frontend/AdminApp.jsx:40, 991` |
| **Unreferenced legacy files** | `backend/store.js` (contains demo messages) and `src/components/` (20 duplicated portfolio components) have zero active imports. | Repo grep verified |
| **Dependencies hygiene** | `@types/*` packages and `tsx` are listed under `dependencies` instead of `devDependencies` (`tsx` is unused by scripts). | `package.json:14-31` |
| **Heavy static assets** | `public/images/Deep_Learning.jpg` (~9.9 MB), `photo5.jpg` (~2.9 MB), and 3 copies of `pdf.worker*.min.mjs` (~1.3 MB each) live in `public/` (excluded from serverless bundle, still shipped in static `dist/`). | `public/` listing |
| **Password hashing algorithm** | Uses salted SHA-256 (with legacy bare SHA-256 fallback) rather than `scrypt`/`bcrypt`/`argon2`. | `backend/middleware/auth.js:25-30`, `backend/routes/auth.js:26-42` |
| **In-memory rate limiting** | `express-rate-limit` default store is per serverless instance, not globally shared. | `backend/middleware/rateLimiter.js` |
| **Permissive CORS** | `app.use(cors())` accepts requests from any origin. | `backend/app.js:52` |
| **Ephemeral `mongo_config.json`** | `POST /api/mongo/connect` writes URI config to `DATA_DIR/mongo_config.json`, which is ephemeral on Vercel (`/tmp/data-storage`). | `backend/db/database.js:55, 62, 1654` |

---

## 4. `UNVERIFIED` Items (Check Manually)

1. **External dashboard settings**: Cloudinary "Allow delivery of PDF and ZIP files", MongoDB Atlas Network Access allowlist, Formspree recipient email verification & reCAPTCHA setting, and exact Vercel project env vars cannot be verified from source code.
2. **Firebase Google Sign-In backend trust**: `src/firebase.js` initializes Firebase Auth, but `backend/routes/auth.js` has no Firebase ID token verification endpoint. Verify exact client login flow in `src/admin-frontend/components/AdminAuthModal.jsx` and `src/context/PortfolioBackendContext.jsx`.
3. **Full `profile` / `projects` / `education` / `experience` / `skills` field lists**: Complete optional field schemas are defined across `backend/models/validators.js`, `src/data/`, and `src/admin-frontend/AdminApp.jsx` — check those files when extending fields.
4. **Full CSS rules for `PasswordInput`**: `src/admin-frontend/admin.css` was not re-read in full during this documentation pass; verify exact `.password-input-*` breakpoints and `forced-colors` rules there if modifying styling.
5. **Hardcoded experience role filter rationale**: Confirm whether `e.role !== 'Senior Full Stack Engineer'` in `backend/routes/portfolio.js:443` is intentional cleanup or obsolete.
