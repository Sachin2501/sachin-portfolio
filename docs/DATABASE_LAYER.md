# Database Layer (`backend/db/database.js`)

- **Purpose**: Explain the shared `MongoClient` singleton, `strictAtlas` write guarantees, local JSON fallback, deleted-ID registry, and `meta/data_version` cross-instance sync.
- **Last verified against code**: 2027-01-01
- **Source files described**: `backend/db/database.js`, `backend/models/index.js`, `vercel.json`

---

## 1. Shared `MongoClient` Pooling (`getSharedClient`, lines `108-149`)

To stay within MongoDB Atlas M0 free-tier connection limits on serverless platforms:

- Cached globally on `global._mongoShared = { uri: null, client: null, promise: null }`.
- Reuses the existing connection promise when `shared.uri === uri`.
- Closes the previous client before opening a new one if `MONGODB_URI` changes (prevents connection leaks).
- Pool and timeout configuration (`database.js:126-132`):

| Option | Value | Purpose |
|---|---|---|
| `maxPoolSize` | `Number(process.env.MONGO_MAX_POOL_SIZE) \|\| 3` | Caps open sockets per serverless instance |
| `minPoolSize` | `0` | Allows Atlas M0 idle scale-down |
| `maxIdleTimeMS` | `10000` | Drops idle sockets after 10 seconds |
| `serverSelectionTimeoutMS` | `5000` | Fails fast if cluster is unreachable |
| `connectTimeoutMS` | `6000` | Bounds TCP/TLS handshake time |

- If `client.connect()` fails, the client is closed and `global._mongoShared` is reset so subsequent requests can retry cleanly (`lines 139-146`).

---

## 2. Local Fallback & Serverless Storage

- **URI resolution** (`database.js:1665`): `process.env.MONGODB_URI || savedUri || ''` (never hardcoded in source).
- **Atlas detection** (`isAtlasConfigured()`, `lines 1749-1759`): Returns `false` if URI is empty, `'local'`, `mongodb://localhost...`, or `mongodb://127.0.0.1...`. Returns `true` for `mongodb+srv://` or remote `mongodb://`.
- **Storage directory (`DATA_DIR`)**:
  - Local dev/Node: `./data-storage/` (gitignored).
  - Vercel/read-only FS (`database.js:55, 62`): `/tmp/data-storage`.
  - `data-storage/**` is excluded from the Vercel serverless bundle (`vercel.json:9`).
- **Dynamic connect (`POST /api/mongo/connect`)**: Calls `db.connectToRealMongo(uri)` (`lines 1960-2056`). Note: `mongo_config.json` persists the selected URI inside `DATA_DIR` (`line 1654`), which is ephemeral on Vercel (`/tmp/data-storage`).

---

## 3. `strictAtlas` Write Semantics (`MongoCollection`, lines `1001-1542`)

Applies to `insertOne` (`line 1031`), `updateOne` (`line 1140`), `deleteOne` (`line 1308`), and `deleteMany` (`line 1446`) when `options.strictAtlas === true` **and** `isAtlasConfigured()` is `true`:

1. **Readiness check**: Calls `ensureStrictAtlasReady()` (`line 1001`) waiting up to ~8 seconds for the Atlas connection.
2. **Snapshot for rollback**: Captures `prevCache = [...this.memoryCache]` and a deep clone of `loadDeletedRegistry()` (`prevDeletedRegistry`) before mutating local memory.
3. **Execute + single retry**: Attempts the remote Atlas write. On first error, logs a warning and retries the write **once**.
4. **Failure rollback**: If the retry also fails:
   - Restores `this.memoryCache` from `prevCache`.
   - Restores `deleted_ids.json` registry from `prevDeletedRegistry`.
   - Throws `this.tagAtlasWriteError(syncError)` (`line 1019`), which sets error metadata so `sendRouteError` (`portfolio.js:51-56`) and `sendContactError` (`contact.js:9-15`) return **HTTP `503`**.
5. **Local-only fallback**: When `MONGODB_URI` is unset, `'local'`, or localhost, `strictAtlas` evaluates to `false` and writes succeed against the local JSON/memory engine.

All admin CRUD routes in `backend/routes/portfolio.js` and contact routes in `backend/routes/contact.js` pass `{ strictAtlas: true }`. `AuditLogModel.create` (`auditLogger.js:114`) also passes `{ strictAtlas: true }`, though `recordAuditLog` catches errors and returns `null` so a failed audit write never turns a succeeded primary mutation into an error.

---

## 4. Deleted-ID Registry (`deleted_ids.json`)

- Stored at `path.join(DATA_DIR, 'deleted_ids.json')` (`database.js:71`).
- Used by `db.<collection>.getDeletedSet()` and `isDocDeleted(doc, deletedSet)` to prevent deleted documents from briefly resurrecting across stale caches.
- **Audit log independence**: Previous `messages__clearedAt` propagation was removed so clearing/deleting contact messages never hides or suppresses `audit_logs` records. `GET /api/audit-logs` and `GET /api/audit-logs/stats` check only `db.auditLogs.getDeletedSet()` (plus request `X-Deleted-Ids`).

---

## 5. Cross-Instance Data Versioning (`meta/data_version`)

- **`bumpDataVersion()`** (`database.js:1761-1790`):
  - Computes `nextV = Math.max(Date.now(), (this._localVersion || 0) + 1)`.
  - Updates in-memory `_localVersion`, `_cachedVersion`, `_cachedVersionAt`, `_knownVersion`.
  - Best-effort upserts `{ _id: 'data_version' }` in Atlas `meta` collection (`2000ms` connect wait, `2500ms` write timeout).
  - Logs a warning on failure; **never throws or fails the caller's request**.
- **`getDataVersion(bypassCache = false)`** (`database.js:1792-1823`):
  - Returns cached version for **3 seconds** (`now - this._cachedVersionAt < 3000`) when `bypassCache` is `false`.
  - Otherwise reads `meta` `{ _id: 'data_version' }` with a `2500ms` timeout, falling back to `_localVersion`.
- **`ensureFresh(force = false)`** (`database.js:1825-1852`):
  - Waits up to `3500ms` for `_connectPromise`.
  - Calls `getDataVersion(Boolean(force))`.
  - If `isLiveAtlas` and `(force || _knownVersion === null || v !== _knownVersion)`, deduplicates concurrent refreshes via `this._ensureFreshPromise` and calls `pullAllFromAtlas(true)` (`lines 1854-1865`) across all 8 collections (`projects`, `certifications`, `education`, `experience`, `skills`, `profile`, `messages`, `auditLogs`).

---

## 6. Known Limitations in Database Layer

- `AuditLogModel.findByIdAndDelete` and `AuditLogModel.deleteMany` (`backend/models/index.js:143-144`) do not forward `options`, so `DELETE /api/audit-logs/:id` and `POST /api/audit-logs/clear` do not currently pass `{ strictAtlas: true }`.
- `UserModel` (`backend/models/index.js:128-136`) does not forward `options` for `strictAtlas`.
- On Vercel, `DATA_DIR = '/tmp/data-storage'` is ephemeral per container instance, so `deleted_ids.json` and `mongo_config.json` do not persist across cold starts. Atlas is the source of truth in production.
- Default admin seeding in `database.js:1707-1708` reads `process.env.ADMIN_INITIAL_PASSWORD || process.env.ADMIN_PASSWORD` and falls back to a hardcoded default admin email at `line 1723` when `ADMIN_EMAIL` is unset (see [`AUTH_AND_SECURITY.md`](AUTH_AND_SECURITY.md)).
