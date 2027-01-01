# Contact Flow & Audit Logs

- **Purpose**: Trace the end-to-end contact submission + Formspree forwarding flow, and document persistent PII-minimized audit logs.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/routes/contact.js`, `backend/routes/auditLogs.js`, `backend/services/auditLogger.js`, `backend/routes/portfolio.js`, `backend/db/database.js`, `backend/models/index.js`

---

## 1. Contact Submission Flow (`POST /api/contact`, `backend/routes/contact.js:264-424`)

Rate limited by `contactRateLimiter` (`10 / 1 hour` per IP, applied **only** to `POST /api/contact`, `backend/app.js:164-169`).

Step-by-step execution:

1. **Validate inputs** (`lines 267-298`):
   - Required non-empty strings: `name` (max 120), `email` (max 254, `EMAIL_REGEX`), `message` (max 10000).
   - Optional: `subject` (default `'Portfolio Contact Inquiry'`, max 200), `inquiryType` (default `'General'`, max 40), `emailAlreadySent`, `skipEmail`.
2. **Deduplicate** (`lines 305-353`):
   - Searches existing `messages` for matching lowercased `email` + lowercased `subject` + trimmed `message`.
   - If found and prior `emailSent === false` (and `shouldForward`), retries Formspree and updates `emailSent`/`emailError`.
   - Returns HTTP `200` with `deduplicated: true`.
3. **Save to MongoDB first** (`lines 358-371`):
   - Generates `id = "msg_<timestamp>_<rand5>"`, sets `status: 'unread'`, `emailSent: Boolean(emailAlreadySent)`, `emailError: null`.
   - Calls `MessageModel.create(..., { strictAtlas: true })`. On Atlas failure, rolls back and returns **HTTP `503`** (never forwards email or fakes success).
4. **Await Audit Log** (`lines 373-381`):
   - Calls `await recordAuditLog({ req, action: 'CREATE', collectionName: 'messages', ... })`.
   - Awaited so Vercel serverless does not freeze before the write finishes.
5. **Await Formspree Forwarding** (`lines 385-406`):
   - Skipped if `emailAlreadySent` or `skipEmail` is truthy.
   - Calls `forwardInquiryToEmail()` (`lines 170-261`) with a `10s` `AbortController` timeout (`FORMSPREE_TIMEOUT_MS = 10000`).
   - Updates `emailSent` and `emailError` on the saved message (`catch(() => null)` so email-status persistence never breaks the response).
6. **Respond** (`lines 411-420`):
   - HTTP `201` with `{ success: true, emailSent, emailError, message, entry, data }`.
   - Note: Even if Formspree fails, MongoDB already holds the message and `emailSent: false` + `emailError` report why forwarding failed.

---

## 2. Formspree Configuration & Diagnostics

`getFormspreeConfig()` (`contact.js:74-138`):
- Strips wrapping quotes and whitespace from `process.env.FORMSPREE_ENDPOINT`.
- Accepts either a raw Formspree form ID (`/^[a-zA-Z0-9]{6,24}$/`) or full `https://formspree.io/f/<form_id>` URL.
- Rejects non-HTTPS URLs, non-Formspree hosts, or paths not matching `/f/<id>` (e.g. accidentally pasting an email address).
- Admin diagnostic route `GET /api/contact/email-status` (`contact.js:157-168`) returns `{ success, configured, valid, host, maskedEndpoint, error }` with `no-store`. Only the last 3 characters of `<form_id>` are shown.

Formspree payload sent (`contact.js:199-207`):
`{ name, email, subject: "[TYPE] subject - from name", inquiryType, message, _replyto: email, _subject }`.

---

## 3. Admin Inbox Actions (`backend/routes/contact.js`)

All admin inbox routes require `authenticateAdmin` and are **exempt** from `contactRateLimiter`:

| Action | Route(s) | `strictAtlas` | Audit Log Action |
|---|---|---|---|
| List inbox | `GET /api/contact/messages` (`line 19`) | Read (`force: true`) | None |
| Mark as read | `PATCH` / `PUT /api/contact/messages/:id/read` (`lines 454-455`) | Yes | `UPDATE` on `messages`, `modifiedFields: ['status', 'readAt']` |
| Delete single | `DELETE /api/contact/messages/:id` (`line 485`) | Yes | `DELETE` on `messages` |
| Clear all | `POST /api/contact/messages/clear`, `DELETE /api/contact/messages` (`lines 481-482`) | Yes | `DELETE` on `messages`, `targetId: 'all'`, `metadata: { operation: 'CLEAR_ALL', deletedCount }` |

---

## 4. Audit Log Persistence & Privacy

### Independence from Message Deletion
- Deleting or clearing contact messages **never** deletes entries from `audit_logs`.
- `messages__clearedAt` propagation was removed from `backend/db/database.js`.
- `msgDeletedSet` filtering was removed from `backend/routes/auditLogs.js` and `backend/routes/portfolio.js:427-441`.
- `GET /api/audit-logs` and `GET /api/audit-logs/stats` filter only using `db.auditLogs.getDeletedSet()` and request `X-Deleted-Ids`.

### PII Stripping (`backend/services/auditLogger.js:9-30`)
When `collectionName === 'messages'`, `sanitizeSnapshot()` stores **only**:
- `id`
- `subject`
- `status`
- `inquiryType`
- `timestamp`
- `createdAt`
- `readAt`
- `updatedAt`

Sender `name`, `email`, and `message` body are stripped before writing to `audit_logs`. (Note: `targetTitle` in `contact.js:378, 441, 502` still includes `${cleanName} — ${cleanSubject}` — see [`DECISIONS_AND_KNOWN_ISSUES.md`](DECISIONS_AND_KNOWN_ISSUES.md).)

### Other Collections
- Strips `passwordHash` and `passwordSalt` (`auditLogger.js:33-34`).
- Redacts any `data:` string or string `> 1000` chars to `[Uploaded Media/PDF (<KB> KB)]` (`lines 36-47`).
- `AuditLogModel.create(logEntry, { strictAtlas: true })` (`line 114`); errors are logged and return `null` so primary mutations are never blocked.

### Viewing & Deleting Audit Logs (`backend/routes/auditLogs.js`)
- `GET /api/audit-logs` (`line 32`): filters by `collection`, `action`, `user`, `search`, `limit` (default `100`, max `500`).
- `GET /api/audit-logs/stats` (`line 104`): returns `{ total, byCollection, byAction, recent24h, admins, lastActivity }`.
- `GET /api/portfolio` (admin): includes the newest `150` audit logs plus `auditStats` (`portfolio.js:486-487`).
- `DELETE /api/audit-logs/:id` (`line 182`) and `POST /api/audit-logs/clear` (`line 212`): permanently remove audit log entries. **Note**: `AuditLogModel.findByIdAndDelete` and `AuditLogModel.deleteMany` (`backend/models/index.js:143-144`) do not currently forward `options`, so these two routes do not enforce `strictAtlas: true`.
