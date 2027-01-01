# Authentication & Security

- **Purpose**: Document JWT authentication, password hashing, bootstrap/recovery flows, rate limiters, CORS/body guards, and security caveats verified in code.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/middleware/auth.js`, `backend/middleware/rateLimiter.js`, `backend/routes/auth.js`, `backend/app.js`, `backend/db/database.js`, `src/firebase.js`, `src/admin-frontend/components/PasswordInput.jsx`

---

## 1. JWT Sessions (`backend/middleware/auth.js`)

- **Algorithm**: HMAC-SHA256 (`HS256`), RFC 7519 format (`createJWT`, `lines 35-59`; `verifyJWT`, `lines 64-103`).
- **Expiry**: `7 * 24 * 60 * 60` seconds (7 days, `line 6`).
- **Secret (`JWT_SECRET`)** (`lines 3-5`):
  - Uses `process.env.JWT_SECRET` when set.
  - **Caveat**: If unset, generates an ephemeral 32-byte random secret cached in `global._portfolioJwtSecret`. On restart or across serverless instances, previously issued tokens fail verification.
- **Token extraction (`getAuthenticatedAdmin`, `lines 108-125`)**:
  - Reads `Authorization: Bearer <token>`, fallback `x-admin-token` header, or fallback `?adminToken=` query param.
  - Requires `user && user.role === 'admin'`.
- **Middleware (`authenticateAdmin`, `lines 151-166`)**:
  - Rejects unauthenticated calls with HTTP `401` and `code: 'AUTH_REQUIRED'` or `'INVALID_TOKEN'`.
  - Attaches verified payload to `req.user`.
- **Logout (`POST /api/auth/logout`, `auth.js:163-170`)**:
  - Deletes the token from the in-memory `activeSessions` `Map`.
  - **Caveat**: Because `verifyJWT()` falls back to stateless HMAC signature verification (`auth.js:78-102`), removing a token from `activeSessions` does **not** revoke it across other Vercel instances or after the Map entry is gone.

---

## 2. Password Hashing & Verification

- **Salt generation**: `crypto.randomBytes(16).toString('hex')` (`generateSalt`, `middleware/auth.js:18-20`).
- **Hashing**: `SHA-256("${password}::${salt}")` (`hashPassword`, `middleware/auth.js:25-30`).
- **Timing-safe compare**: `safeEqual()` wraps `crypto.timingSafeEqual` after length check (`routes/auth.js:17-23`).
- **Verification (`verifyPassword`, `routes/auth.js:26-42`)**:
  1. Checks salted SHA-256 if both `user.passwordSalt` and `user.passwordHash` exist.
  2. Falls back to legacy bare SHA-256 only when `user.passwordSalt` is absent.
- **Minimum password length**: `6` characters on `/change-password` (`auth.js:231`) and `/reset-password` (`auth.js:355`).

Note: The codebase uses salted SHA-256 (not `bcrypt`, `scrypt`, or `argon2`).

---

## 3. Account Lifecycle & Env-Gated Auth Endpoints (`backend/routes/auth.js`)

| Flow | Endpoint | Rule |
|---|---|---|
| Registration | `POST /api/auth/register` (`line 45`) | **Disabled (`403`)** — single admin account only. |
| Bootstrap login | `POST /api/auth/login` (`lines 76-96`) | `ADMIN_INITIAL_PASSWORD` works **only** when zero `role === 'admin'` users exist in the DB and login identifier is `'admin'` or `DEFAULT_ADMIN_EMAIL`. Remove env var after first login and password change. |
| Legacy seeding | `backend/db/database.js:1707-1708` | Also reads `ADMIN_PASSWORD` as an undocumented fallback when `ADMIN_INITIAL_PASSWORD` is unset. |
| Passcode login | `POST /api/auth/verify` (`lines 173-207`) | Disabled (`403`) unless `ADMIN_PASSCODE` is set. Uses `safeEqual`. |
| Change password | `POST /api/auth/change-password` (`lines 210-338`) | Requires valid admin JWT or matching `currentPassword`. Creates DB user record if authenticated via env login and none exists yet. Always verifies `currentPassword` if provided or caller is unauthenticated. |
| Password reset | `POST /api/auth/reset-password` (`lines 341-428`) | Reads `ADMIN_RECOVERY_KEY \|\| ADMIN_PASSCODE` (`line 362`). Disabled (`403`) if neither is set. Creates `admin` user if missing and identifier matches `'admin'` or `DEFAULT_ADMIN_EMAIL`. |

---

## 4. Rate Limiting (`backend/middleware/rateLimiter.js` & `backend/app.js`)

All limiters use `express-rate-limit` with `standardHeaders: true`, `legacyHeaders: false`.

| Limiter | Window | Max / IP | Scope / Skip Rule |
|---|---|---|---|
| `globalApiLimiter` (`rateLimiter.js:8-28`) | 15 min | `5000` | Mounted on `/api` (`app.js:129`). Skips `GET`, `/health`, `/portfolio`, `/stats`. |
| `contactRateLimiter` (`rateLimiter.js:35-47`) | 1 hour | `10` | Mounted on `/api/contact` (`app.js:164-169`) **only** when `req.method === 'POST' && req.path === '/'`. Limiter also sets `skip: req => req.method !== 'POST'`. Admin inbox routes are never counted. |
| `authRateLimiter` (`rateLimiter.js:54-65`) | 15 min | `25` | Mounted on `/api/auth` (`app.js:170`) and `/api/mongo/connect` (`app.js:172`). Note: includes `/api/auth/me` and `/api/auth/logout`. |
| `analyticsRateLimiter` (`rateLimiter.js:72-82`) | 1 min | `300` | Mounted on `/api/analytics/track` (`app.js:171`). |

**Serverless caveat**: `express-rate-limit` uses an in-memory store by default. Limits apply **per serverless instance**, not globally across concurrent Vercel function instances.

---

## 5. Additional Security Protections

- **Reverse proxy trust**: `app.set('trust proxy', 1)` (`backend/app.js:26`) ensures `req.ip` reflects the client IP behind Vercel/proxy hops.
- **Body size & base64 guards** (`backend/app.js:29-93`): On Vercel, JSON bodies `> 4 MB`, single base64 fields `> 3 MB`, and combined base64 payloads `> 3.5 MB` return HTTP `413`.
- **Upload validation** (`backend/services/cloudinaryService.js:4-108`): Strict extension + MIME allowlist (`.pdf`, `.jpg`, `.jpeg`, `.png`, `.webp`); max `5 MB` image / `10 MB` PDF.
- **Admin-only data gating**:
  - `GET /api/portfolio`: returns `messages`, `auditLogs`, `auditStats`, `runtime`, `uptimeSeconds`, and `database` only when `getAuthenticatedAdmin(req)` succeeds (`backend/routes/portfolio.js:408-410, 463-469`).
  - `GET /api/stats`: returns `0` for message counts when unauthenticated (`backend/routes/stats.js:49-64`).
  - `GET /api/contact/email-status`: admin-only and masks the Formspree form ID (`backend/routes/contact.js:127-135, 157`).
- **Audit log PII stripping**: `sanitizeSnapshot()` strips sender `name`, `email`, and `message` body for `messages` audit entries (`backend/services/auditLogger.js:9-30`).
- **Client-side password UX**: `PasswordInput` (`src/admin-frontend/components/PasswordInput.jsx:1-186`) auto-hides revealed passwords on submit, disable, unmount, `visibilitychange` (hidden), and `pagehide`.
- **Optional Firebase Google Sign-In**: `src/firebase.js:1-81` initializes Firebase only when `apiKey` and `projectId` are present; server-side trust verification of Firebase ID tokens is `UNVERIFIED` (not observed in `backend/routes/auth.js` — check `src/admin-frontend/components/AdminAuthModal.jsx` and `PortfolioBackendContext.jsx` for how Google Sign-In completes login).

---

## 6. Security Notes & Hardening Recommendations

- **Hardcoded fallback admin email**: `backend/routes/auth.js:15`, `backend/db/database.js:1723`, `backend/services/auditLogger.js:70`, and `src/firebase.js:48` embed a default `<ADMIN_EMAIL>` fallback string. Prefer setting `ADMIN_EMAIL` / `VITE_ADMIN_EMAIL` strictly via environment variables.
- **Query param token acceptance**: `getAuthenticatedAdmin` (`middleware/auth.js:114-116`) accepts `?adminToken=` in query strings, which can leak into server/proxy logs. Prefer `Authorization: Bearer` headers only.
- **CORS policy**: `app.use(cors())` (`backend/app.js:52`) allows any origin. Consider restricting to explicit Portfolio/Admin origins in production.
- **Password KDF**: Migrate from salted SHA-256 to `scrypt` (built into Node `crypto`) or `argon2`/`bcrypt` if stronger brute-force resistance is needed.
- **Serverless logout**: Stateless JWTs remain valid until expiry (`7d`) if used against a different serverless container after logout.
