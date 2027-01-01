# Environment Variables Reference

- **Purpose**: Complete inventory of every `process.env.*` and `import.meta.env.*` variable referenced across the codebase, documented by name only (no real values).
- **Last verified against code**: 2027-01-01
- **Source files described**: `.env.example`, `server.js`, `backend/app.js`, `backend/db/database.js`, `backend/middleware/auth.js`, `backend/routes/auth.js`, `backend/routes/contact.js`, `backend/routes/github.js`, `backend/routes/portfolio.js`, `backend/routes/stats.js`, `backend/services/cloudinaryService.js`, `scripts/report-media.js`, `src/App.jsx`, `src/config/api.js`, `src/firebase.js`

Never commit `.env` or real values. Variables marked **`[SHARED]`** must match across both Vercel projects when both deploy `/api/*`.

---

## 1. Backend Variables (Server-Only — Never Prefix with `VITE_`)

| Variable | Required | Default / Fallback | Where Read | Notes |
|---|---|---|---|---|
| `MONGODB_URI` **`[SHARED]`** | Prod | Empty (local JSON fallback) | `backend/db/database.js:1665, 1749`, `scripts/report-media.js:71` | Format: `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/sachin_portfolio_db?retryWrites=true&w=majority`. |
| `MONGO_MAX_POOL_SIZE` | Optional | `3` | `backend/db/database.js:127` | Keep small (`2`–`3`) on MongoDB Atlas M0 free tier. |
| `JWT_SECRET` **`[SHARED]`** | Prod | Ephemeral random hex per process | `backend/middleware/auth.js:4` | Strong 32+ byte secret. Without it, sessions break across restarts/cold starts. |
| `CLOUDINARY_CLOUD_NAME` **`[SHARED]`** | For uploads | Empty | `backend/services/cloudinaryService.js:28` | Cloudinary dashboard cloud name. |
| `CLOUDINARY_API_KEY` **`[SHARED]`** | For uploads | Empty | `backend/services/cloudinaryService.js:29` | Cloudinary API key. |
| `CLOUDINARY_API_SECRET` **`[SHARED]`** | For uploads | Empty | `backend/services/cloudinaryService.js:30` | Server-only API secret. |
| `ADMIN_EMAIL` **`[SHARED]`** | Optional | Hardcoded `<ADMIN_EMAIL>` fallback in code | `backend/routes/auth.js:15`, `backend/db/database.js:1723` | Used for login matching and initial seeding. Recommended to set explicitly. |
| `ADMIN_INITIAL_PASSWORD` | Bootstrap only | Empty | `backend/routes/auth.js:77`, `backend/db/database.js:1707` | Allowed on `/api/auth/login` **only** when zero admin accounts exist in DB. Remove after first login and password change. |
| `ADMIN_PASSWORD` *(legacy)* | Do not use | Empty | `backend/db/database.js:1708` | **Undocumented legacy fallback** read only during DB seeding if `ADMIN_INITIAL_PASSWORD` is unset. Not listed in `.env.example` or `README.md`. |
| `ADMIN_PASSCODE` | Optional | Empty (disabled) | `backend/routes/auth.js:175, 362` | Enables `POST /api/auth/verify`. **Also** acts as a fallback key for `POST /api/auth/reset-password` if `ADMIN_RECOVERY_KEY` is unset! |
| `ADMIN_RECOVERY_KEY` | Optional | Falls back to `ADMIN_PASSCODE` | `backend/routes/auth.js:362` | Required for `POST /api/auth/reset-password` (unless `ADMIN_PASSCODE` is set). |
| `GITHUB_TOKEN` | Optional | Unauthenticated | `backend/routes/github.js:144-145` | Read-only public-scope GitHub PAT to raise `/api/github/*` rate limits. |
| `FORMSPREE_ENDPOINT` | Optional | Empty (email skipped) | `backend/routes/contact.js:75` | Accepts `https://formspree.io/f/<form_id>` or raw `<form_id>`. |
| `PORT` | Local/Node | `3000` | `server.js:39` | Express listen port (`server.js` only; ignored on Vercel). |
| `NODE_ENV` | Local/Node | `'development'` | `server.js:40`, `backend/routes/stats.js:15` | `'production'` serves built `dist/` static files from `server.js`. |
| `VERCEL` | Platform-set | Falsy | `backend/app.js:29`, `backend/routes/portfolio.js:123`, `backend/routes/github.js:16, 118` | Automatically set by Vercel. Enables 4 MB 413 guards, `204` on `/realtime/stream`, 5m GitHub TTL, and skips disk writes. |

---

## 2. Frontend Variables (`VITE_*` — Bundled into Browser JS, No Secrets)

| Variable | Portfolio Project | Admin Project | Where Read | Notes |
|---|---|---|---|---|
| `VITE_APP_MODE` | `portfolio` | `admin` | `src/App.jsx:10` | Default `'both'` if unset. |
| `VITE_API_BASE_URL` | Empty (same-origin) | Empty or shared API URL | `src/config/api.js:5` | No trailing slash. Legacy `*.onrender.com` URLs are ignored. |
| `VITE_PORTFOLIO_PUBLIC_URL` | Unused | Live Portfolio URL | `src/App.jsx:17` | Used by Admin's "View Live Portfolio" button when standalone. |
| `VITE_FIREBASE_API_KEY` | Unused | Optional | `src/firebase.js:14` | Public Firebase Web SDK config (Admin Google Sign-In only). |
| `VITE_FIREBASE_AUTH_DOMAIN` | Unused | Optional | `src/firebase.js:15` | Same. |
| `VITE_FIREBASE_PROJECT_ID` | Unused | Optional | `src/firebase.js:12` | Same. |
| `VITE_FIREBASE_STORAGE_BUCKET` | Unused | Optional | `src/firebase.js:17` | Same. |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Unused | Optional | `src/firebase.js:18` | Same. |
| `VITE_FIREBASE_APP_ID` | Unused | Optional | `src/firebase.js:13` | Same. |
| `VITE_FIREBASE_DATABASE_ID` | Unused | Optional | `src/firebase.js:16` | Same. |
| `VITE_ADMIN_EMAIL` | Unused | Optional | `src/firebase.js:48` | Falls back to hardcoded `<ADMIN_EMAIL>` in code if unset. |

---

## 3. Vite Built-In Flags

- `import.meta.env.DEV` — Vite built-in boolean used to gate localhost dev behavior (e.g., `EventSource` SSE in `src/context/PortfolioBackendContext.jsx`).

---

## 4. Generating `JWT_SECRET`

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Note: `server.js:9-37` includes a minimal zero-dependency `.env` loader for local dev that never overrides already-set `process.env` keys.
