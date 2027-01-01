# Cloudinary & Media Lifecycle

- **Purpose**: Document the link-only certificate/resume policy, upload validation, Cloudinary upload/replace/rollback/delete flow, PDF preview URL derivation, legacy media endpoints, and the read-only media audit script.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/services/cloudinaryService.js`, `backend/routes/portfolio.js`, `scripts/report-media.js`, `src/admin-frontend/components/FileUploadZone.jsx`, `src/admin-frontend/AdminApp.jsx`, `vercel.json`

---

## 1. Configuration (`backend/services/cloudinaryService.js:27-44`)

Required backend-only environment variables (never prefix with `VITE_`):
- `CLOUDINARY_CLOUD_NAME`
- `CLOUDINARY_API_KEY`
- `CLOUDINARY_API_SECRET`

`ensureCloudinaryConfigured()` configures `cloudinary.v2` with `secure: true` and returns `false` if any variable is empty.

**Required Cloudinary Dashboard setting** (`UNVERIFIED` in code — external dashboard setting noted in `.env.example` and `README.md`):
- **Settings → Security → Enable "Allow delivery of PDF and ZIP files"** so uploaded PDF certificates and resumes do not return HTTP `401`.

---

## 2. Allowed Folders, Types & Size Limits

| Setting | Value | Source |
|---|---|---|
| Certificates folder | `portfolio/certificates` | `cloudinaryService.js:21` |
| Resume folder | `portfolio/resume` | `cloudinaryService.js:22` |
| Allowed image MIME / ext | `image/jpeg`, `image/jpg`, `image/png`, `image/webp` (`.jpg`, `.jpeg`, `.png`, `.webp`) | `cloudinaryService.js:4-15` |
| Allowed PDF MIME / ext | `application/pdf` (`.pdf`) | `cloudinaryService.js:11-16` |
| Max image size | `5 MB` (`5 * 1024 * 1024`) | `cloudinaryService.js:18` |
| Max PDF size | `10 MB` (`10 * 1024 * 1024`) | `cloudinaryService.js:19` |
| Multer storage | `multer.memoryStorage()` capped at `10 MB` (single field `'file'`) | `portfolio.js:74-90` |

`validateUploadedFile()` (`cloudinaryService.js:51-108`) validates MIME type, file extension, and byte size. It accepts `application/octet-stream` only when the extension matches an allowed type.

---

## 3. Link-Only Policy (Task 13)

To keep MongoDB documents small and avoid Vercel's `4.5 MB` serverless payload limit:

```js
// backend/routes/portfolio.js:59-60
const DATA_URL_REJECT_MESSAGE =
  'Upload the file as multipart/form-data. Only Cloudinary links are stored in the database.';
```

Enforced with **HTTP `400`** on:
- `POST /api/certifications` (`portfolio.js:839`)
- `PUT /api/certifications/:id` (`portfolio.js:923`)
- `POST /api/resume` & `PUT /api/resume` (`portfolio.js:1630`)
- `PUT /api/profile` (`portfolio.js:1552`) — rejects `data:` for `file`, `fileUrl`, `image`, `preview`, `link`, `resumeUrl`.

**Exception**: Profile display images `heroImage`, `aboutImage`, and `logoImage` are still allowed as `data:` URLs on `PUT /api/profile` (`portfolio.js:1542-1550`).

**Legacy frontend path to note**: `src/admin-frontend/AdminApp.jsx:40, 991` still imports and calls `renderPdfFirstPageToPng` when editing an **experience** certificate. That path was outside the Task 13 certifications/resume scope.

---

## 4. Upload, Replace, Rollback & Delete Lifecycle

### Upload (`uploadBufferToCloudinary`, `cloudinaryService.js:114-165`)
- Validates file (`400` on invalid), checks Cloudinary config (`500` if missing).
- Strips non-alphanumeric chars from base filename and truncates to `60` chars.
- Calls `cloudinary.uploader.upload_stream({ folder, resource_type: 'auto', use_filename: true, unique_filename: true, filename_override })`.
- Returns `{ fileUrl: result.secure_url, publicId: result.public_id, resourceType, fileType, originalName }`.
- Errors surface as HTTP `502`.

### Derived PDF Preview URLs (`buildCloudinaryPdfPreviewUrl`, `cloudinaryService.js:171-187`)
- For PDFs stored with `resourceType === 'image'` on `res.cloudinary.com`:
  - Transforms `.../image/upload/<rest>.pdf` into `.../image/upload/pg_1,f_jpg,q_auto,w_600/<rest>.jpg`.
- Returns `''` if the PDF was stored as `raw` or is not a Cloudinary URL.
- Used on `POST /api/certifications` (`portfolio.js:855`) and `PUT /api/certifications/:id` (`portfolio.js:951`) so no base64 thumbnail is generated or stored.

### Replace & Rollback
1. New file is uploaded to Cloudinary **before** deleting the old asset.
2. MongoDB write runs with `{ strictAtlas: true }`.
3. **On DB error**: `deleteFromCloudinary(uploadedAsset.publicId, uploadedAsset.resourceType)` runs in `catch` to avoid orphaned files (`portfolio.js:1706-1708` for resume; same pattern in certifications).
4. **On DB success**: Old asset is deleted from Cloudinary using stored `publicId` or parsed URL (`parseCloudinaryUrl`, `cloudinaryService.js:193-245`).

### Delete (`deleteFromCloudinary`, `cloudinaryService.js:252-311`)
- Calls `cloudinary.uploader.destroy(publicId, { resource_type, invalidate: true })`.
- If `'not found'`, retries with alternate resource type (`image` ↔ `raw`) and without file extension.
- Never throws when asset is missing or Cloudinary is unconfigured, so DB deletion is not blocked.

---

## 5. Legacy Binary Proxy & Offloading Routes

For any older `data:` records still sitting in MongoDB:
- `GET /api/profile/media/:field` (`portfolio.js:164-201`): Allowed fields `heroImage`, `aboutImage`, `logoImage`, `resumeUrl`. Streams decoded binary with `Cache-Control: public, max-age=31536000, immutable`, or `302` redirects if already a URL.
- `GET /api/certifications/:id/file.pdf` & `GET /api/certifications/:id/file` (`portfolio.js:780`): Serves stored `data:` media or redirects.
- Wire optimizers (`optimizeProfileForWire`, `portfolio.js:210-244`; `optimizeCertForWire`, `portfolio.js:246-299`) replace any `data:` string `> 50 KB` (`50 * 1024`) with the proxy URL above. (Note: an inline comment at `portfolio.js:252` says `~100 KB`, while the actual constant is `50 * 1024`.)
- `PUT /api/profile` and `ProfileModel.update()` refuse to overwrite stored data with self-referential `/api/profile/media/` URLs.

---

## 6. Auditing Legacy Media (`scripts/report-media.js`)

Run the read-only media report via:

```bash
npm run report:media
```

Behavior (`scripts/report-media.js:1-123`):
- If `MONGODB_URI` is remote (not unset/localhost/`127.0.0.1`), opens a temporary `MongoClient({ maxPoolSize: 1, serverSelectionTimeoutMS: 8000 })`, scans `certifications` and `profile`, and closes the client in `finally`.
- Otherwise scans local `data-storage/certifications.json` and `data-storage/profile.json`.
- Flags any field in `['file', 'fileUrl', 'image', 'preview', 'link', 'resumeUrl']` (and `profile.resume.*`) starting with `data:` or `/certificates/`.
- Prints human-readable summaries including base64 KB sizes. **Makes zero database writes.**
