# Vercel Deployment Guide (Hobby / Free Tier)

- **Purpose**: Explain `vercel.json`, dual-project split deployment vs unified deployment, external service requirements (Atlas, Cloudinary, Formspree), and Vercel Hobby serverless constraints.
- **Last verified against code**: 2027-01-01
- **Source files described**: `vercel.json`, `api/index.js`, `package.json`, `backend/app.js`, `backend/db/database.js`, `backend/routes/portfolio.js`, `backend/routes/github.js`, `.env.example`

---

## 1. `vercel.json` Breakdown

| Setting | Value | Rationale |
|---|---|---|
| `framework` | `"vite"` | Builds React SPA |
| `installCommand` | `"npm install --legacy-peer-deps"` | Handles peer dependency compatibility (e.g. `react-pdf` with React 18) |
| `buildCommand` | `"npm run build"` | Outputs static bundle to `dist/` |
| `outputDirectory` | `"dist"` | Static assets directory |
| `functions["api/index.js"].maxDuration` | `30` | 30-second execution ceiling for Atlas + Cloudinary + Formspree calls |
| `functions["api/index.js"].excludeFiles` | `"{dist/**,public/assets/**,public/images/**,public/vendor/**,public/pdf.worker*.mjs,public/certificates/**,data-storage/**}"` | Strips heavy static assets and local JSON storage from the serverless function bundle |
| Header `/assets/(.*)` | `public, max-age=31536000, immutable` | Long-lived cache for Vite content-hashed files |
| Header `/(certificates\|images)/(.*)` | `public, max-age=86400, stale-while-revalidate=604800` | 1-day cache + 7-day SWR |
| Rewrite `/api/(.*)` | `/api/index.js` | Routes all API traffic to Express 5 |
| Rewrite `/((?!api/).*)` | `/index.html` | SPA client-side fallback |

Note: `package.json:40-45` also pins `overrides.react-pdf` to `$react` / `$react-dom`.

---

## 2. Two-Project Split Deployment (Recommended)

Import this same Git repository into two Vercel projects:

| Setting | Portfolio Project | Admin Project |
|---|---|---|
| `VITE_APP_MODE` | `portfolio` | `admin` |
| `VITE_PORTFOLIO_PUBLIC_URL` | Not needed | Public URL of Portfolio project |
| `VITE_API_BASE_URL` | Empty (same-origin `/api/*`) | Empty (own `/api/*`) **or** Portfolio project's origin (no trailing slash) |
| Backend secrets (`MONGODB_URI`, `JWT_SECRET`, `CLOUDINARY_*`, `ADMIN_EMAIL`, `GITHUB_TOKEN`, `FORMSPREE_ENDPOINT`) | Set on project | **Must match identically** if Admin also serves `/api/*` |

See [`ENVIRONMENT_VARIABLES.md`](ENVIRONMENT_VARIABLES.md) for the full variable table.

---

## 3. External Service Setup Checklist

1. **MongoDB Atlas (M0 Free Tier)**:
   - Under **Network Access**, allow Vercel serverless egress (`0.0.0.0/0` or Atlas peering; exact rule `UNVERIFIED` in repo).
   - Database name used by code: `sachin_portfolio_db` (`backend/db/database.js:1999`).
   - Keep `MONGO_MAX_POOL_SIZE=3` (default) so concurrent lambdas don't exhaust M0 connection limits.
   - Bootstrap the first admin account using `ADMIN_INITIAL_PASSWORD`, sign in, change your password from the Admin panel, then **remove `ADMIN_INITIAL_PASSWORD`** from Vercel env vars.
2. **Cloudinary**:
   - Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
   - Under **Settings → Security**, enable **"Allow delivery of PDF and ZIP files"** so PDF certificates/resumes open without HTTP `401` (`UNVERIFIED` in code — dashboard toggle).
3. **Formspree**:
   - Set `FORMSPREE_ENDPOINT` to `https://formspree.io/f/<form_id>` (or `<form_id>`).
   - Verify recipient email and disable reCAPTCHA in the Formspree dashboard so server-side forwarding from `/api/contact` succeeds (`UNVERIFIED` in code — dashboard setting).
   - After deploying, check `GET /api/contact/email-status` with an Admin JWT.

---

## 4. Serverless Constraints & Code Mitigations

- **4.5 MB request body ceiling**: `backend/app.js:29-93` caps JSON bodies at `4mb`, single base64 fields at `3mb`, and total base64 at `3.5mb`, returning HTTP `413`. Binary uploads use `multipart/form-data` (multer -> Cloudinary).
- **Read-only filesystem**: `backend/db/database.js:55, 62` uses `/tmp/data-storage` on Vercel (ephemeral per container). `backend/routes/github.js:118` skips writing `github_cache.json`.
- **No persistent SSE**: `GET /api/realtime/stream` returns `204` when `process.env.VERCEL` is truthy (`portfolio.js:123-125`).
- **In-memory rate limits & logout map**: Both `express-rate-limit` and `activeSessions` live in instance memory and reset on cold starts / aren't shared across parallel containers.
- **Frozen background work**: `POST /api/contact` awaits MongoDB write, `recordAuditLog`, and Formspree forwarding *before* sending the HTTP response (`contact.js:358-406`).

---

## 5. Heavy Static Assets Notice

Check `public/` before hitting Vercel deployment size limits:
- `public/images/Deep_Learning.jpg` (~9.9 MB)
- `public/images/photo5.jpg` (~2.9 MB)
- `public/images/My_portfolio.png` (~1.4 MB)
- `public/images/Food_Delivery_App.png` (~1.1 MB)
- Three PDF worker copies in `public/`: `pdf.worker.6.3.289.min.mjs`, `pdf.worker.6.5.438.min.mjs`, `pdf.worker.min.mjs` (~1.3 MB each)

These are excluded from the `api/index.js` function bundle via `vercel.json:9`, so they do not bloat serverless cold starts, though they are still deployed to static hosting (`dist/`).
