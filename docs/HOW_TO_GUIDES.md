# How-To Guides

- **Purpose**: Practical copy-pasteable recipes for common developer and operator tasks in this repository.
- **Last verified against code**: 2027-01-01
- **Source files described**: `package.json`, `server.js`, `backend/db/database.js`, `backend/models/index.js`, `backend/routes/portfolio.js`, `backend/routes/contact.js`, `backend/services/auditLogger.js`, `scripts/report-media.js`

---

## 1. Run Locally (Full-Stack with Local Fallback)

```bash
npm install --legacy-peer-deps
cp .env.example .env          # Optional for local JSON fallback
npm run dev                   # Starts Express + Vite middleware on http://localhost:3000
```

- Public portfolio: `http://localhost:3000/`
- Admin panel (`VITE_APP_MODE=both`): `http://localhost:3000/admin` (or `#admin`, or `Ctrl+Shift+A` / `Alt+A`)
- API status: `http://localhost:3000/api`
- Health check: `http://localhost:3000/api/health`

---

## 2. Run the Read-Only Legacy Media Report

Check whether any `certifications` or `profile` documents still hold `data:` base64 strings or `/certificates/` relative paths:

```bash
# Against local data-storage/ JSON
npm run report:media

# Against MongoDB Atlas (read-only, maxPoolSize: 1)
MONGODB_URI="<MONGODB_URI>" npm run report:media
```

To fix any flagged items, re-upload them as `multipart/form-data` PDFs/images through the Admin panel so Cloudinary URLs replace the legacy values.

---

## 3. Add a New Admin-Protected CRUD Resource (Checklist)

Follow the exact existing pattern used by `projects`, `education`, `experience`, and `skills`:

1. **Collection**: Register a `new MongoCollection('<name>', defaultData, this)` in `backend/db/database.js` and include it in `bindRealCollection(...)` and `pullAllFromAtlas(...)`.
2. **Model wrapper**: Add `<Name>Model` in `backend/models/index.js` forwarding `options = {}` on `create`, `findByIdAndUpdate`, `findByIdAndDelete`, and `deleteMany`.
3. **Routes** in `backend/routes/portfolio.js`:
   - `GET /<name>`: call `await db.ensureFresh(false)`.
   - `POST`, `PUT`, `DELETE`: protect with `authenticateAdmin`, pass `{ strictAtlas: true }`, wrap errors with `sendRouteError(res, err)` (returns HTTP `503` on Atlas write failure), and call `await recordAuditLog(...)`.
4. **Cache-Control**: Add the route name to the CDN cache regex in `backend/app.js:153` if public read should be cached (`s-maxage=60, stale-while-revalidate=300`).
5. **Audit stats**: Optionally add the collection key to `byCollection` in `backend/routes/auditLogs.js:115-124` and `backend/routes/portfolio.js:304-313`.
6. **Frontend**: Wire fetch/create/update/delete handlers in `src/context/PortfolioBackendContext.jsx`, propagating real HTTP errors (especially `503` and `400`).

---

## 4. Verify `FORMSPREE_ENDPOINT` Without Exposing Secrets

Call the admin-only diagnostic endpoint:

```bash
curl -H "Authorization: Bearer <ADMIN_TOKEN>" \
  "https://<YOUR_API_HOST>/api/contact/email-status"
```

Expected healthy response:

```json
{
  "success": true,
  "configured": true,
  "valid": true,
  "host": "formspree.io",
  "maskedEndpoint": "https://formspree.io/f/•••••xyz",
  "error": null
}
```

If `valid: false`, inspect `error` (common cause: pasting an email address instead of `https://formspree.io/f/<form_id>`).

---

## 5. Rotate `JWT_SECRET` or Admin Password

- **Rotate `JWT_SECRET`**:
  1. Generate a new secret: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
  2. Update `JWT_SECRET` on **both** Vercel projects (if both serve `/api/*`) and redeploy.
  3. All existing JWTs immediately become invalid; sign in again in the Admin panel.
- **Change Admin password**:
  - Use the Admin panel's Change Password modal (`POST /api/auth/change-password`), or recover via `ADMIN_RECOVERY_KEY` (`POST /api/auth/reset-password`).
  - After first bootstrap login, remove `ADMIN_INITIAL_PASSWORD` from Vercel env vars.

---

## 6. Force a Fresh Atlas Sync / GitHub Revalidate

```bash
# Force Atlas pull (requires Admin JWT; returns Cache-Control: private, no-store)
curl -H "Authorization: Bearer <ADMIN_TOKEN>" \
  "https://<YOUR_API_HOST>/api/portfolio?sync=1"

# Force GitHub proxy refresh (subject to 30s min gap)
curl -X POST -H "Authorization: Bearer <ADMIN_TOKEN>" \
  "https://<YOUR_API_HOST>/api/github/revalidate"
```

---

## 7. Verify Code Changes Before Deploying

```bash
npm run build
npm run lint
node --check server.js
node --check backend/app.js
node --check backend/db/database.js
npm run report:media
```
