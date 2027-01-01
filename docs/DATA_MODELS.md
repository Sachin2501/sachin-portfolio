# Data Models & Collections

- **Purpose**: Document MongoDB collections, wrapper models, key fields, ID rules, and wire-format transformations.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/models/index.js`, `backend/models/validators.js`, `backend/db/database.js`, `backend/routes/portfolio.js`, `backend/routes/contact.js`, `backend/services/auditLogger.js`

---

## 1. Collection Inventory

Database name: `sachin_portfolio_db` (hardcoded default in `backend/db/database.js:1967, 1999`).

| Collection | Model Wrapper (`backend/models/index.js`) | Purpose | `options` / `strictAtlas` Forwarded? |
|---|---|---|---|
| `projects` | `ProjectModel` (`lines 3-11`) | Portfolio projects & SEO fields | Yes (`create`, `findByIdAndUpdate`, `findByIdAndDelete`, `deleteMany`) |
| `certifications` | `CertificationModel` (`lines 13-22`) | Certifications & Cloudinary file metadata | Yes (`create`, `updateOne`, `findByIdAndUpdate`, `findByIdAndDelete`, `deleteMany`) |
| `education` | `EducationModel` (`lines 24-32`) | Academic entries | Yes (`create`, `findByIdAndUpdate`, `findByIdAndDelete`, `deleteMany`) |
| `experience` | `ExperienceModel` (`lines 34-42`) | Work experience & linked certificate metadata | Yes (`create`, `findByIdAndUpdate`, `findByIdAndDelete`, `deleteMany`) |
| `skills` | `SkillModel` (`lines 44-52`) | Skills & proficiency categories | Yes (`create`, `findByIdAndUpdate`, `findByIdAndDelete`, `deleteMany`) |
| `messages` | `MessageModel` (`lines 54-62`) | Contact form inquiries & Formspree delivery status | Yes (`find`, `create`, `findByIdAndUpdate`, `findByIdAndDelete`, `deleteMany`) |
| `profile` | `ProfileModel` (`lines 64-126`) | Single canonical doc (`id: 'config'`) with bio, photos, and active `resume` | Yes (`update` passes `options` to `findByIdAndUpdate`/`create`) |
| `users` | `UserModel` (`lines 128-136`) | Admin account credentials (`passwordSalt`, `passwordHash`, `role`) | No |
| `audit_logs` | `AuditLogModel` (`lines 138-145`) | Mutation audit trail | Partial (`find`, `create` forward `options`; `findByIdAndDelete` and `deleteMany` do **not**) |
| `analytics` | `db.analytics` (no model wrapper) | Single counter doc `{ id: 'stats', pageViews }` | Accessed via `db.analytics.findOne` / `incrementField` (`backend/routes/stats.js:66, 96`) |
| `meta` | `this.metaCollection` (`backend/db/database.js:1774, 1804`) | Cross-instance sync doc `{ _id: 'data_version', v, updatedAt }` | Written best-effort by `bumpDataVersion()` |

---

## 2. Canonical Document Shapes

### `profile` (`id: 'config'`)

`ProfileModel.get()` (`backend/models/index.js:65-75`) prefers `id === 'config' || _id === 'config'`, falling back to the most recently updated document. `ProfileModel.update()` (`lines 76-125`) removes duplicate non-`config` profile documents and refuses to overwrite stored media with its own `/api/profile/media/` proxy URL.

Key fields observed across `portfolio.js` and `report-media.js`:
- Identity/text fields: `name`, `authorUid`, `updatedAt`, plus portfolio bio/social metadata (`UNVERIFIED`: full list of optional UI bio fields lives in `src/data/` and `src/admin-frontend/AdminApp.jsx`).
- Profile images: `heroImage`, `aboutImage`, `logoImage` (still permitted as `data:` URLs on `PUT /api/profile`; offloaded to `/api/profile/media/:field?v=<versionTag>` on wire when `> 50 KB`).
- Active resume fields: `resumeUrl`, `fileUrl`, `publicId`, `resourceType`, `fileType`, `originalName`, and nested `resume` object (cleared to `''` / `null` on `DELETE /api/resume`, `portfolio.js:1748-1758`).

### `certifications`

Key media fields enforced by Task 13 (`portfolio.js:826-1035`, `cloudinaryService.js:153-187`):
- `fileUrl`, `file`, `link`: HTTPS Cloudinary URL (no `data:` URLs on new writes).
- `publicId`, `resourceType` (`'image'` | `'raw'`), `fileType` (`'pdf'` | `'image'`), `originalName`.
- `preview`, `image`: For PDFs stored as `resourceType: 'image'`, derived as `pg_1,f_jpg,q_auto,w_600` JPG URL (`buildCloudinaryPdfPreviewUrl`).
- Wire optimization (`optimizeCertForWire`, `portfolio.js:246-299`): Any legacy `data:` value larger than `MAX_CERT_DATA_URL_BYTES` (`50 * 1024`) is replaced by `/api/certifications/:id/file.pdf?v=<tag>` (for PDFs) or `/api/certifications/:id/file?field=<field>&v=<tag>` (for images).

### `messages` (`backend/routes/contact.js:358-371`)

```json
{
  "_id": "msg_<timestamp>_<rand5>",
  "id": "msg_<timestamp>_<rand5>",
  "name": "Sender Name (max 120 chars)",
  "email": "sender@example.com (max 254 chars)",
  "subject": "Subject (max 200 chars)",
  "message": "Body (max 10000 chars)",
  "inquiryType": "General (max 40 chars)",
  "emailSent": true,
  "emailError": null,
  "timestamp": "2027-01-01T00:00:00.000Z",
  "createdAt": "2027-01-01T00:00:00.000Z",
  "status": "unread",
  "readAt": "optional ISO string when marked read"
}
```

### `audit_logs` (`backend/services/auditLogger.js:92-112`)

```json
{
  "id": "audit_<timestamp>_<rand6>",
  "timestamp": "2027-01-01T00:00:00.000Z",
  "action": "CREATE | UPDATE | DELETE",
  "collectionName": "projects | certifications | education | experience | skills | profile | messages",
  "targetId": "string",
  "targetTitle": "string (max 200 chars)",
  "changedBy": {
    "username": "admin",
    "email": "<ADMIN_EMAIL>",
    "name": "Sachin Kumar (Admin)",
    "role": "admin",
    "userId": "admin_default"
  },
  "diff": {
    "before": "sanitized snapshot or null",
    "after": "sanitized snapshot or null",
    "modifiedFields": ["field1"]
  },
  "metadata": {
    "ipAddress": "first x-forwarded-for or req.ip",
    "userAgent": "max 255 chars",
    "method": "POST | PUT | PATCH | DELETE",
    "endpoint": "/api/..."
  }
}
```

**Message privacy rule** (`auditLogger.js:9-30`): For `collectionName === 'messages'`, `sanitizeSnapshot()` retains **only** `id`, `subject`, `status`, `inquiryType`, `timestamp`, `createdAt`, `readAt`, and `updatedAt`. Sender `name`, `email`, and `message` body are stripped before saving.

**Media redaction rule** (`auditLogger.js:36-47`): For other collections, `passwordHash`/`passwordSalt` are deleted, and any string starting with `data:` or longer than `1000` characters (at top level or one nested object level) is replaced with `[Uploaded Media/PDF (<KB> KB)]`.

### `users` (`backend/routes/auth.js:264-272, 309-313`)

- `id` / `_id`, `username`, `email`, `name`, `role` (`'admin'`), `passwordSalt` (16-byte random hex), `passwordHash` (SHA-256 of `${password}::${salt}`), `updatedAt`.
- `verifyPassword()` (`auth.js:26-42`) also supports legacy bare SHA-256 when `passwordSalt` is absent.

### `projects`, `education`, `experience`, `skills`

- Every document uses string `id` and/or Mongo `_id`. `buildMongoOrFilter()` (`backend/db/database.js:164`) matches both string IDs and valid 24-hex `ObjectId` values.
- `skills` additionally supports fallback lookup by skill name when no ID matches (`backend/db/database.js:973`).
- `experience` records with `role === 'Senior Full Stack Engineer'` are filtered out of `GET /api/portfolio` (`backend/routes/portfolio.js:443`), though not filtered out of `GET /api/experience` (`UNVERIFIED`: check if intentional legacy seed cleanup).

---

## 3. Input Validation

Server-side validators live in `backend/models/validators.js` (453 lines). Contact fields are additionally validated directly in `backend/routes/contact.js:267-298` (`EMAIL_REGEX`, non-empty strings, length caps). File upload validation lives in `backend/services/cloudinaryService.js:51-108` (MIME + extension allowlist: PDF, JPG, JPEG, PNG, WEBP; 5 MB image / 10 MB PDF).
