# Technical Documentation Index

- **Purpose**: Central index to the deep technical documentation for this repository. For project introduction, feature overview, and quick start, see [`../README.md`](../README.md).
- **Last verified against code**: 2027-01-01
- **Source files described**: `README.md`, `AGENTS.md`, and all files listed inside each linked document below.

---

## Start Here

- **Project introduction & quick start**: [`../README.md`](../README.md)
- **Operating rules for AI agents & contributors**: [`../AGENTS.md`](../AGENTS.md)

Where [`../README.md`](../README.md) and the source code disagree, **these technical docs follow the actual source code**. Known gaps are summarized in [`DECISIONS_AND_KNOWN_ISSUES.md`](DECISIONS_AND_KNOWN_ISSUES.md).

---

## Documentation Directory

| Document | Focus |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | System topology, dual-project deployment modes, request lifecycle, runtime entry points (`server.js`, `api/index.js`), and repo layout |
| [`API_REFERENCE.md`](API_REFERENCE.md) | Complete endpoint catalog across all Express routers with auth rules, rate limits, query params, request/response shapes, and status codes |
| [`DATA_MODELS.md`](DATA_MODELS.md) | MongoDB collection schemas, model wrappers (`backend/models/index.js`), validators, wire-format optimizations, and ID handling |
| [`DATABASE_LAYER.md`](DATABASE_LAYER.md) | Shared `MongoClient` pooling, `strictAtlas` retry/rollback/HTTP `503`, local JSON fallback, deleted-ID registry, and `meta/data_version` |
| [`AUTH_AND_SECURITY.md`](AUTH_AND_SECURITY.md) | JWT lifecycle, password hashing, bootstrap/recovery env vars, `authenticateAdmin`, rate limiters, CORS, body limits, and security gaps |
| [`CLOUDINARY_AND_MEDIA.md`](CLOUDINARY_AND_MEDIA.md) | Link-only certificate/resume policy, `multipart/form-data` validation, Cloudinary upload/replace/rollback/delete, PDF preview URLs, legacy proxy routes, and `scripts/report-media.js` |
| [`REALTIME_SYNC_AND_CACHING.md`](REALTIME_SYNC_AND_CACHING.md) | `GET /api/version`, `useDataVersionSync`, idle/visibility polling, localhost-only SSE (`204` on Vercel), CDN `Cache-Control` matrix, and GitHub proxy caching |
| [`FRONTEND_GUIDE.md`](FRONTEND_GUIDE.md) | `VITE_APP_MODE` routing, `PortfolioBackendContext`, `PasswordInput`, public sections, admin tabs, error handling, and legacy duplicate components |
| [`CONTACT_AND_AUDIT_LOGS.md`](CONTACT_AND_AUDIT_LOGS.md) | Contact submission flow (dedup -> Atlas -> audit log -> Formspree), diagnostic endpoint, persistent audit logs, PII stripping, and stats |
| [`ENVIRONMENT_VARIABLES.md`](ENVIRONMENT_VARIABLES.md) | Complete inventory of backend, frontend (`VITE_*`), built-in, and legacy/undocumented env vars |
| [`DEPLOYMENT_VERCEL.md`](DEPLOYMENT_VERCEL.md) | Vercel Hobby (Free Tier) configuration (`vercel.json`), split vs unified deployments, Atlas/Cloudinary/Formspree setup, and serverless constraints |
| [`HOW_TO_GUIDES.md`](HOW_TO_GUIDES.md) | Step-by-step recipes for local dev, adding a CRUD resource, rotating credentials, checking legacy media, and debugging deployments |
| [`TESTING_AND_TROUBLESHOOTING.md`](TESTING_AND_TROUBLESHOOTING.md) | Verification commands, manual smoke-test checklists, and diagnostic playbooks for common failures (`503`, `413`, `401`, `400`, `429`, email issues) |
| [`DECISIONS_AND_KNOWN_ISSUES.md`](DECISIONS_AND_KNOWN_ISSUES.md) | Architecture decisions, removed features, confirmed technical debt, mismatches, and `UNVERIFIED` items |
| [`CHANGELOG.md`](CHANGELOG.md) | Chronological log of verified architectural and hardening changes reflected in the current codebase |

---

## Conventions Used in These Docs

- **Placeholders only**: Never expect real secrets, URIs, tokens, or personal emails here. Placeholders look like `<MONGODB_URI>`, `<JWT_SECRET>`, `<ADMIN_EMAIL>`, `<ADMIN_TOKEN>`.
- **Source citations**: Claims cite repository-relative paths, function/route names, and line numbers verified on **2027-01-01**.
- **`UNVERIFIED` marker**: Any behavior that depends on external dashboard settings, runtime environment values, or unread code sections is explicitly marked `UNVERIFIED` with what to check.
