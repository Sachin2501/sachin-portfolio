# Sachin Kumar — Full-Stack Portfolio & Admin CMS

![Portfolio Preview](public/images/My_portfolio.png)

A full-stack personal portfolio platform with a separate **Admin Control Panel (CMS)** for **Sachin Kumar**, built with **React 18**, **Vite**, **Express 5**, **MongoDB Atlas**, and **Cloudinary**. Designed to deploy cleanly on **Vercel Hobby (Free Tier)** as either a unified app or two separate projects (Public Portfolio + Admin Dashboard) sharing the same database and media storage.

---

## Features

### Public Portfolio (`VITE_APP_MODE=portfolio`)
- **Modern Responsive UI**: React 18 SPA with dark/light theme persistence, scroll progress indicator, smooth section reveals, and mobile drawer navigation.
- **Dynamic Profile & Resume**: Live-synced hero/about/logo photos (served via versioned, immutable binary media URLs) and interactive Resume preview/download modal.
- **Projects, Experience, Education & Skills**: Dynamically fetched from MongoDB with project live/GitHub links, SEO metadata, and experience details.
- **Interactive Certificates Showcase**: Filterable certifications gallery with in-page PDF/image viewer and direct downloads powered by Cloudinary.
- **GitHub Activity Widget**: Live repositories, contribution calendar, and recent activity feed via `/api/github/:username` with trimmed payloads, CDN caching, and 5-minute visible/active refresh.
- **Contact Form & Analytics**: Contact submissions saved to MongoDB (with duplicate protection) and forwarded to email via Formspree; pageviews tracked at most once per browser session.

### Admin Control Panel (`VITE_APP_MODE=admin`)
- **Full CRUD CMS**: Add, edit, and delete **Projects**, **Certifications**, **Education**, **Experience**, **Skills**, **Profile & Photos**, **Resume**, and **Project SEO**.
- **Cloudinary Media Lifecycle**: Multipart file uploads (PDF up to 10 MB, JPG/PNG/WEBP up to 5 MB) stored in `portfolio/certificates` and `portfolio/resume`. Replacements upload the new asset before deleting the old one; DB failures automatically roll back the uploaded Cloudinary file.
- **Messages Inbox**: Read, mark as read, delete, or clear contact inquiries stored in MongoDB.
- **Audit Logs & Analytics**: Full change history (`CREATE` / `UPDATE` / `DELETE`) with collection/action filters, summary stats, and deletion controls.
- **Database Inspector**: View health/counts and test/switch MongoDB connections (`POST /api/mongo/connect`, admin-protected).
- **Authentication & Account Security**: JWT-authenticated Admin login, password change, optional env-configured passcode login, optional recovery-key reset, and optional Firebase Google Sign-In.

---

## Architecture & Vercel Free-Tier Optimizations

- **Single Shared MongoDB Pool**: One process-wide `MongoClient` (`global._mongoShared`) with `maxPoolSize: 3`, `minPoolSize: 0`, `maxIdleTimeMS: 10000`, and automatic cleanup on URI changes or failed connects. Falls back to an embedded local JSON/memory engine when `MONGODB_URI` is unset.
- **Lightweight Version-Based Sync**: Replaces serverless-unfriendly SSE with a `meta/data_version` document in Atlas and `GET /api/version` (3s server cache + `public, s-maxage=30, stale-while-revalidate=60`). The client polls only while the tab is **visible** and the user has been **active within the last 5 minutes** (60s public, 30s admin, exponential backoff on errors). Admin mutations still refetch immediately with `?sync=1`. Local dev continues to support SSE on `localhost`.
- **CDN Caching Policy**:
  - Public read routes (`/api/projects`, `/certifications`, `/education`, `/experience`, `/skills`, `/profile`, `/seo`): `public, s-maxage=60, stale-while-revalidate=300`
  - `/api/portfolio?light=1&v=<version>`: `public, s-maxage=3600, stale-while-revalidate=86400`
  - `/api/github/*`: `public, s-maxage=300, stale-while-revalidate=3600` (5m server TTL on Vercel, 30s minimum gap on `?refresh=1`)
  - Auth, messages, audit logs, stats, admin, and `?sync=1` / `Authorization` requests: `private, no-store`
- **Slim Wire Payloads**: No base64 image or PDF larger than 50 KB leaves list/portfolio responses; large profile/certificate media streams from versioned binary endpoints (`/api/profile/media/:field`, `/api/certifications/:id/file`). Public responses never expose private DB connection details, messages, or audit logs.
- **Serverless Safety & Limits**:
  - Every `fs` write is wrapped in `try/catch`; Vercel uses `/tmp/data-storage` and skips read-only `public/` and `github_cache.json` writes.
  - Oversized JSON/base64 requests (>4 MB on Vercel) return a clean `413` asking for `multipart/form-data`.
  - Rate limiting via `express-rate-limit` (including **25 attempts / 15 min** per IP on auth and `/api/mongo/connect`).

---

## Tech Stack

- **Frontend**: React 18, JavaScript (ESNext / JSX), Vite 5, Lucide React, `react-pdf` / `pdfjs-dist`
- **Backend**: Node.js (ES Modules), Express 5, `multer`, `cors`, `express-rate-limit`
- **Database**: MongoDB Atlas (native `mongodb` driver v7) + local JSON/memory fallback
- **Media Storage**: Cloudinary (`cloudinary` v2)
- **Optional Auth**: Firebase Auth (Google Sign-In for Admin)
- **Deployment**: Vercel Serverless Functions (`api/index.js`) + Static Vite SPA (`dist/`)

---

## Project Structure

```text
├── api/
│   └── index.js                 # Vercel Serverless Function entry for /api/*
├── backend/
│   ├── app.js                   # Express app, CORS, 413 guard, rate limits, Cache-Control
│   ├── store.js                 # Backend store exports
│   ├── db/
│   │   └── database.js          # Shared MongoClient singleton, local fallback, data versioning
│   ├── middleware/
│   │   ├── auth.js              # JWT creation/verification & authenticateAdmin guard
│   │   └── rateLimiter.js       # Global, contact, auth (25/15m), & analytics rate limiters
│   ├── models/
│   │   ├── index.js             # Collection model wrappers
│   │   └── validators.js        # Server-side input validation & sanitization
│   ├── routes/
│   │   ├── portfolio.js         # /portfolio, /version, /profile, /resume, CRUD, /seo, /mongo/connect
│   │   ├── auth.js              # /auth/login, /me, /logout, /verify, /change-password, /reset-password
│   │   ├── contact.js           # /contact & admin /contact/messages endpoints
│   │   ├── auditLogs.js         # Admin-only /audit-logs endpoints
│   │   ├── github.js            # Cached & trimmed /github proxy + admin revalidate routes
│   │   └── stats.js             # /health, /stats, & /analytics/track
│   └── services/
│       ├── auditLogger.js       # Writes audit log entries for mutations
│       └── cloudinaryService.js # Upload, validation, URL parsing, & delete helpers
├── public/
│   ├── certificates/            # Local certificate PDFs & previews (dev/fallback)
│   ├── images/                  # Static images & project screenshots
│   └── favicon.svg
├── src/
│   ├── App.jsx                  # Mode router ('portfolio' | 'admin' | 'both')
│   ├── main.jsx                 # React DOM entry
│   ├── index.css                # Global styles, themes, animations
│   ├── firebase.js              # Optional Firebase Web SDK setup (Admin Google Sign-In)
│   ├── config/
│   │   └── api.js               # API base URL resolver (VITE_API_BASE_URL)
│   ├── context/
│   │   └── PortfolioBackendContext.jsx # Centralized state, sync, & admin API mutations
│   ├── hooks/
│   │   └── useDataVersionSync.js # Visibility- & 5m-idle-aware /api/version poller
│   ├── portfolio-frontend/      # Public portfolio app & components
│   ├── admin-frontend/          # Admin CMS app, CSS, & dashboard tabs
│   ├── components/              # Shared UI components
│   └── data/                    # Initial seed data modules
├── server.js                    # Local dev & standalone Node production server
├── vercel.json                  # Vercel build, static cache headers, & /api rewrite
├── .env.example                 # Environment variable template (placeholders only)
└── package.json
```

---

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Copy environment template and fill in your values (optional for local fallback)
cp .env.example .env

# 3. Start full-stack dev server (Express API + Vite middleware on http://localhost:3000)
npm run dev
```

In unified mode (`VITE_APP_MODE=both`), access the Admin Panel via `/admin`, `#admin`, or `Ctrl+Shift+A` (`Alt+A`).

### Useful Scripts

```bash
npm run dev      # Start Express + Vite dev server on port 3000
npm run build    # Build production frontend bundle to dist/
npm run lint     # Run TypeScript check (tsc --noEmit)
npm run start    # Run production Express server (serves dist/ + /api)
```

---

## Environment Variables

See [`.env.example`](.env.example) for the complete, commented template. Never commit `.env` or real credentials (`.env*`, `data-storage/`, `node_modules/`, and `dist/` are gitignored).

### Backend Variables (Server-only — never prefix with `VITE_`)

| Variable | Required? | Purpose |
|---|---|---|
| `MONGODB_URI` | Required in prod | MongoDB Atlas connection string (`mongodb+srv://...`). Local fallback is used if unset. |
| `MONGO_MAX_POOL_SIZE` | Optional | Max pooled connections per serverless instance (default: `3`). |
| `JWT_SECRET` | Required in prod | Random 32+ byte secret for signing Admin JWT sessions (7-day expiry). |
| `CLOUDINARY_CLOUD_NAME` | Required for uploads | Cloudinary cloud name. |
| `CLOUDINARY_API_KEY` | Required for uploads | Cloudinary API key. |
| `CLOUDINARY_API_SECRET` | Required for uploads | Cloudinary API secret (backend-only). |
| `ADMIN_EMAIL` | Optional | Primary admin email for login matching & initial seeding. |
| `ADMIN_INITIAL_PASSWORD` | Bootstrap only | Allowed **only** when no admin account exists in MongoDB. Remove after first login & password change. |
| `ADMIN_PASSCODE` | Optional | Enables `POST /api/auth/verify`. Leave blank to keep disabled. |
| `ADMIN_RECOVERY_KEY` | Optional | Required for `POST /api/auth/reset-password`. Leave blank to keep disabled. |
| `GITHUB_TOKEN` | Optional | Read-only GitHub token to raise `/api/github` rate limits. |
| `FORMSPREE_ENDPOINT` | Optional | Custom Formspree endpoint for contact form email forwarding. |

### Frontend Variables (`VITE_*` — bundled into browser JS, NO secrets)

| Variable | Portfolio Project | Admin Project | Purpose |
|---|---|---|---|
| `VITE_APP_MODE` | `portfolio` | `admin` | Locks deployment to Public Portfolio or Admin CMS (`both` for local/unified). |
| `VITE_API_BASE_URL` | Empty (same-origin) | Shared API URL or empty | Backend API origin without trailing slash (legacy `onrender.com` URLs ignored). |
| `VITE_PORTFOLIO_PUBLIC_URL` | Not needed | Live Portfolio URL | Used by the Admin panel's "View Live Portfolio" link. |
| `VITE_FIREBASE_*` & `VITE_ADMIN_EMAIL` | Not needed | Optional | Public Firebase web config only if enabling Admin Google Sign-In. |

---

## Deploying to Vercel (Two Separate Projects)

1. Import the same repository into two Vercel projects: **Portfolio** and **Admin**.
2. Set `VITE_APP_MODE=portfolio` on the Portfolio project and `VITE_APP_MODE=admin` (plus `VITE_PORTFOLIO_PUBLIC_URL`) on the Admin project.
3. Configure **identical** backend variables (`MONGODB_URI`, `JWT_SECRET`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, and optionally `ADMIN_EMAIL`, `GITHUB_TOKEN`, `FORMSPREE_ENDPOINT`) on both projects (or point `VITE_API_BASE_URL` on Admin to the Portfolio project's API URL).
4. **MongoDB Atlas**: Allow Vercel serverless connections under Network Access and create your admin user via `ADMIN_INITIAL_PASSWORD` on first boot (then remove `ADMIN_INITIAL_PASSWORD` once you sign in and update your password).
5. **Cloudinary**: Under **Settings -> Security**, enable **"Allow delivery of PDF and ZIP files"** so PDF certificates and resumes open without HTTP 401.
6. Deploy both projects (`vercel.json` is already configured for Vite + `/api/*` serverless routing and static asset caching).

---

## API Overview

| Group | Endpoints | Auth |
|---|---|---|
| **Sync & Public Read** | `GET /api/version`, `GET /api/portfolio`, `GET /api/projects`, `GET /api/certifications`, `GET /api/education`, `GET /api/experience`, `GET /api/skills`, `GET /api/profile`, `GET /api/seo`, `GET /api/resume` | Public (CDN-cached; admin token unlocks private fields on `/portfolio` & `/seo`) |
| **Media Streams** | `GET /api/profile/media/:field`, `GET /api/certifications/:id/file(.pdf)` | Public |
| **GitHub Proxy** | `GET /api/github/:username`, `GET /api/github/contributions`, `GET /api/github/:username/contributions` | Public (CDN-cached) |
| **GitHub Revalidate** | `POST /api/github/revalidate`, `/contributions/revalidate`, `/:username/revalidate` | Admin JWT |
| **CMS Mutations** | `POST`/`PUT`/`DELETE` on `/api/projects`, `/certifications`, `/education`, `/experience`, `/skills`, `/resume`, plus `PUT /api/profile`, `PUT /api/projects/:id/seo` | Admin JWT |
| **Contact & Inbox** | `POST /api/contact` (public, rate-limited); `GET /api/contact/messages`, `PATCH`/`PUT /messages/:id/read`, `DELETE /messages/:id`, `POST /messages/clear` | Admin JWT for inbox actions |
| **Audit & DB** | `GET`/`DELETE` `/api/audit-logs`, `POST /api/audit-logs/clear`, `POST /api/mongo/connect` | Admin JWT |
| **Auth** | `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/verify`, `POST /api/auth/change-password`, `POST /api/auth/reset-password` | Public/rate-limited (`register` disabled `403`) |
| **Health & Analytics** | `GET /api/health`, `GET /api/stats`, `POST /api/analytics/track` | Public (`stats` hides messages unless Admin JWT) |

---

**Built by Sachin Kumar**
