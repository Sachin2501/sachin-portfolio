# Testing & Troubleshooting

- **Purpose**: Provide verification commands, manual smoke-test checklists, and troubleshooting guides for common runtime errors.
- **Last verified against code**: 2027-01-01
- **Source files described**: `package.json`, `backend/app.js`, `backend/db/database.js`, `backend/middleware/auth.js`, `backend/middleware/rateLimiter.js`, `backend/routes/contact.js`, `backend/routes/portfolio.js`, `backend/routes/auditLogs.js`, `backend/services/cloudinaryService.js`

---

## 1. Automated Checks Available

No unit/integration test framework (`jest`, `vitest`, `playwright`, etc.) is configured in `package.json:6-13`. Available automated checks:

| Command | What It Checks |
|---|---|
| `npm run build` | Vite production build compiles frontend into `dist/` |
| `npm run lint` | TypeScript check (`tsc --noEmit`) |
| `npm run report:media` | Read-only scan for legacy `data:` or `/certificates/` links |
| `node --check <file>` | JavaScript ES module syntax check |

---

## 2. Manual Smoke-Test Checklist

Run after changes to backend routes, auth, DB, media, or contact flows:

1. **Health & metadata**: `GET /api/health` returns `status: 'healthy'` and expected `rateLimiting` strings (`5000 / 15 min (non-GET)`, `10 / 1 hour`, `25 / 15 min`).
2. **Public read privacy**: Unauthenticated `GET /api/portfolio` returns empty `messages: []`, `auditLogs: []`, and omits `database`/`runtime`. Unauthenticated `GET /api/stats` returns `messages: 0`.
3. **Auth guard**: Unauthenticated write requests (`POST /api/projects`, `DELETE /api/contact/messages/x`, `GET /api/audit-logs`, `POST /api/mongo/connect`) return HTTP `401`.
4. **Disabled register**: `POST /api/auth/register` returns HTTP `403`.
5. **Contact flow**:
   - `POST /api/contact` saves message to Atlas `messages`, creates `audit_logs` entry (`CREATE` with sender email/name/body stripped from `diff`), and forwards to Formspree (`emailSent: true` when configured).
   - Submitting identical payload again returns `200` with `deduplicated: true`.
   - Deleting/clearing messages leaves `audit_logs` intact.
6. **Admin rate-limit isolation**: Rapidly calling `GET /api/contact/messages` and `PATCH /api/contact/messages/:id/read` with an Admin JWT never triggers `429` from `contactRateLimiter`.
7. **Link-only media guard**:
   - `POST /api/certifications` with `{ "fileUrl": "data:application/pdf;base64,AAAA" }` returns HTTP `400` (`DATA_URL_REJECT_MESSAGE`).
   - `POST /api/resume` with `data:` returns HTTP `400`.
   - `PUT /api/profile` with `{ "resumeUrl": "data:..." }` returns HTTP `400`, while `{ "heroImage": "data:image/png;base64,..." }` is still accepted.
8. **Vercel SSE suppression**: When `VERCEL=1`, `GET /api/realtime/stream` returns HTTP `204`.
9. **PasswordInput UX**: On desktop and mobile touch, eye icon toggles visibility without closing the keyboard, keeps caret position, and auto-hides on submit/background tab.

---

## 3. Troubleshooting Common Errors

| Symptom / Status | Likely Cause | Fix / Where to Check |
|---|---|---|
| **HTTP `503`** on admin save/delete or contact submit | `strictAtlas` write failed after 8s wait + 1 retry and rolled back (`backend/db/database.js:1001-1542`). | Check `MONGODB_URI`, Atlas Network Access allowlist, cluster status, and Vercel function logs. |
| **HTTP `413` `BASE64_PAYLOAD_TOO_LARGE`** | JSON body `> 4 MB`, single base64 `> 3 MB`, or combined base64 `> 3.5 MB` on Vercel (`backend/app.js:29-93`). | Upload files as `multipart/form-data` instead of base64 JSON. |
| **HTTP `400`** `"Upload the file as multipart/form-data..."` | Sent a `data:` URL to certifications, resume, or `PUT /api/profile` link fields (`portfolio.js:59-60`). | Use `multipart/form-data` (`file` field) or pass an existing HTTPS Cloudinary URL. |
| **HTTP `401`** when opening a Cloudinary PDF | Cloudinary account security blocks PDF delivery (`UNVERIFIED` dashboard toggle). | Cloudinary Dashboard → **Settings → Security → Allow delivery of PDF and ZIP files**. |
| **HTTP `401`** after Vercel cold start / redeploy | `JWT_SECRET` is unset, so each serverless instance generated a random secret (`middleware/auth.js:3-5`), or mismatched across projects. | Set identical 32+ byte `JWT_SECRET` on both Vercel projects and redeploy. |
| **HTTP `403`** on `/api/auth/verify` or `/reset-password` | `ADMIN_PASSCODE` or `ADMIN_RECOVERY_KEY` is blank. | Expected when disabled; configure in server env only when needed. |
| **HTTP `429`** on `/api/contact` | Over 10 `POST /api/contact` submissions/hour from one IP (`rateLimiter.js:35-47`). | Wait or verify client isn't retrying automatically; confirm admin calls aren't hitting `POST /api/contact`. |
| **Message saved in Atlas, no email received** | Missing/invalid `FORMSPREE_ENDPOINT`, unverified Formspree email, or Formspree reCAPTCHA enabled. | Check `GET /api/contact/email-status` (admin) and inspect `emailError` on the message doc in Atlas. |
| **Message reached Formspree email, missing in Admin** | Check whether `POST /api/contact` failed with `503` or Admin is reading stale/wrong DB. | Verify `MONGODB_URI` matches across both Vercel projects; check `GET /api/contact/messages` with `Authorization: Bearer <ADMIN_TOKEN>`. |
| **Audit logs missing after message delete** | Older builds deleted/filtered audit logs alongside messages. | Ensure current code is deployed (`contact.js` no longer deletes audit logs; `auditLogs.js` no longer filters by `msgDeletedSet`). |
| **`npm install` peer dependency error** | `react-pdf` v11 peer conflict with React 18. | Use `npm install --legacy-peer-deps` (already set in `vercel.json:3`). |
