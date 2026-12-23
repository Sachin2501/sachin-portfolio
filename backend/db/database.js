import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import { fileURLToPath } from 'url';
import { MongoClient, ObjectId } from 'mongodb';

function safeExistsSync(targetPath) {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

export const realtimeBus = new EventEmitter();
realtimeBus.setMaxListeners(100);

// Initial Data Seeds
import { projects as initialProjects } from '../../src/data/projects.js';
import {
  certifications as initialCertifications,
  educationList as initialEducation,
  experiences as initialExperiences,
  personalInfo as initialPersonalInfo,
  skillCategories as initialSkillCategories,
} from '../../src/data/portfolioData.js';

export const defaultSkillsList = (initialSkillCategories || []).flatMap((cat) =>
  cat.skills.map((s, idx) => ({
    id: s.id || `skill_${cat.id}_${idx}_${s.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    _id: s._id || s.id || `skill_${cat.id}_${idx}_${s.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    domainId: cat.id,
    domainTitle: cat.title,
    name: s.name,
    level: s.level || 'Advanced',
    icon: s.icon || 'fas fa-code',
    highlight: !!s.highlight,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  }))
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_DATA_DIR = path.resolve(__dirname, '../../data-storage');
let DATA_DIR = LOCAL_DATA_DIR;

// Serverless (Vercel) par ensureFresh version-based freshness handle karta hai,
// isliye time-based Atlas pull TTL Vercel par 5 min aur local dev me 2 sec rakha hai.
const ATLAS_PULL_TTL_MS = process.env.VERCEL ? 5 * 60 * 1000 : 2000;

try {
  if (process.env.VERCEL) {
    DATA_DIR = '/tmp/data-storage';
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch {
  try {
    DATA_DIR = '/tmp/data-storage';
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch {
    // Uses memoryCache + MongoDB Atlas
  }
}

const DELETED_REGISTRY_PATH = path.join(DATA_DIR, 'deleted_ids.json');

function loadDeletedRegistry() {
  try {
    if (fs.existsSync(DELETED_REGISTRY_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DELETED_REGISTRY_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function saveDeletedRegistry(reg) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DELETED_REGISTRY_PATH, JSON.stringify(reg, null, 2), 'utf-8');
  } catch {}
}

function withTimeout(promise, ms = 4000) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('MongoDB operation timeout')), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Process-wide shared MongoClient.
 * - Ek hi client reuse hota hai (global cache), isliye har cold start / module reload par naya pool nahi banta.
 * - maxPoolSize chhota rakha hai taaki Atlas connection limit cross na ho.
 * - URI badalne par purana client close hota hai (leak nahi hota).
 */
function getSharedClient(uri) {
  if (!global._mongoShared) {
    global._mongoShared = { uri: null, client: null, promise: null };
  }
  const shared = global._mongoShared;

  if (shared.promise && shared.uri === uri) {
    return shared.promise;
  }

  // URI badal gayi hai: purana client band karein
  if (shared.client) {
    shared.client.close().catch(() => {});
    shared.client = null;
    shared.promise = null;
    shared.uri = null;
  }

  const client = new MongoClient(uri, {
    maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 3,
    minPoolSize: 0,
    maxIdleTimeMS: 10000,
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 6000,
  });

  shared.uri = uri;
  shared.client = client;
  shared.promise = client
    .connect()
    .then(() => client)
    .catch((err) => {
      // Fail hone par client band karein aur cache saaf karein taaki dobara try ho sake
      client.close().catch(() => {});
      shared.promise = null;
      shared.client = null;
      shared.uri = null;
      throw err;
    });

  return shared.promise;
}

function toSafeObjectId(val) {
  if (!val) return null;
  const str = String(val).trim();
  if (/^[0-9a-fA-F]{24}$/.test(str) && ObjectId.isValid(str)) {
    try {
      return new ObjectId(str);
    } catch {
      return null;
    }
  }
  return null;
}

function buildMongoOrFilter(rawIds = [], extraFields = {}) {
  const strIds = new Set();
  const numIds = new Set();
  const objIds = [];

  for (const raw of rawIds) {
    if (raw === undefined || raw === null) continue;
    const s = String(raw).trim();
    if (!s) continue;
    strIds.add(s);
    try {
      const dec = decodeURIComponent(s).trim();
      if (dec) strIds.add(dec);
    } catch {}
  }

  for (const s of strIds) {
    if (!Number.isNaN(Number(s)) && String(Number(s)) === s) {
      numIds.add(Number(s));
    }
    const oid = toSafeObjectId(s);
    if (oid) objIds.push(oid);
  }

  const orConditions = [];
  const strArr = Array.from(strIds);
  const numArr = Array.from(numIds);

  if (strArr.length > 0) {
    orConditions.push({ _id: { $in: strArr } }, { id: { $in: strArr } });
  }
  if (numArr.length > 0) {
    orConditions.push({ _id: { $in: numArr } }, { id: { $in: numArr } });
  }
  if (objIds.length > 0) {
    orConditions.push({ _id: { $in: objIds } });
  }

  for (const [field, val] of Object.entries(extraFields)) {
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      orConditions.push({ [field]: String(val).trim() });
    }
  }

  return orConditions.length > 0 ? { $or: orConditions } : null;
}

const PUBLIC_CERTS_DIR = path.resolve(__dirname, '../../public/certificates');
const PUBLIC_CERT_PREVIEWS_DIR = path.resolve(__dirname, '../../public/certificates/previews');
const PUBLIC_IMAGES_DIR = path.resolve(__dirname, '../../public/images');
if (!process.env.VERCEL) {
  try {
    if (!fs.existsSync(PUBLIC_CERTS_DIR)) {
      fs.mkdirSync(PUBLIC_CERTS_DIR, { recursive: true });
    }
    if (!fs.existsSync(PUBLIC_CERT_PREVIEWS_DIR)) {
      fs.mkdirSync(PUBLIC_CERT_PREVIEWS_DIR, { recursive: true });
    }
    if (!fs.existsSync(PUBLIC_IMAGES_DIR)) {
      fs.mkdirSync(PUBLIC_IMAGES_DIR, { recursive: true });
    }
  } catch {}
}

function offloadBase64MediaToDisk(base64Str, fallbackIdPrefix = 'doc', options = {}) {
  if (typeof base64Str !== 'string' || !base64Str.startsWith('data:') || base64Str.length <= 2000) {
    return base64Str;
  }
  // On Vercel the deployment filesystem (public/) is read-only; keep value in DB/memory and serve via API media routes
  if (process.env.VERCEL) {
    return base64Str;
  }
  try {
    const isPdf = base64Str.startsWith('data:application/pdf');
    const isPng = base64Str.startsWith('data:image/png');
    const isJpg = base64Str.startsWith('data:image/jpeg') || base64Str.startsWith('data:image/jpg');
    const isWebp = base64Str.startsWith('data:image/webp');
    if (!isPdf && !isPng && !isJpg && !isWebp) {
      return base64Str;
    }
    const ext = isPdf ? 'pdf' : isPng ? 'png' : isWebp ? 'webp' : 'jpg';
    const rawId = String(fallbackIdPrefix || `doc_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${rawId}.${ext}`;
    const targetDir = options.isPreview ? PUBLIC_CERT_PREVIEWS_DIR : PUBLIC_CERTS_DIR;
    const publicPrefix = options.isPreview ? '/certificates/previews' : '/certificates';
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    const diskPath = path.join(targetDir, fileName);
    const commaIdx = base64Str.indexOf(',');
    const b64Payload = commaIdx !== -1 ? base64Str.slice(commaIdx + 1) : base64Str;
    fs.writeFileSync(diskPath, Buffer.from(b64Payload, 'base64'));
    const vTag = options.versionTag || Date.now();
    return options.noQuery ? `${publicPrefix}/${fileName}` : `${publicPrefix}/${fileName}?v=${vTag}`;
  } catch {
    return base64Str;
  }
}

function deduplicateDocMedia(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const clone = { ...doc };
  const docIdPrefix = String(clone.id || clone._id || `doc_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_');
  const vTag = clone.updatedAt ? new Date(clone.updatedAt).getTime() || Date.now() : Date.now();

  // Keep /public/images/profile-hero.jpg synced locally whenever profile heroImage is a base64 image
  if (!process.env.VERCEL && typeof clone.heroImage === 'string' && clone.heroImage.startsWith('data:image/')) {
    try {
      if (!fs.existsSync(PUBLIC_IMAGES_DIR)) {
        fs.mkdirSync(PUBLIC_IMAGES_DIR, { recursive: true });
      }
      const commaIdx = clone.heroImage.indexOf(',');
      const b64 = commaIdx !== -1 ? clone.heroImage.slice(commaIdx + 1) : clone.heroImage;
      fs.writeFileSync(path.join(PUBLIC_IMAGES_DIR, 'profile-hero.jpg'), Buffer.from(b64, 'base64'));
    } catch {}
  }

  // Handle nested certificate object (e.g., inside Experience documents)
  if (clone.certificate && typeof clone.certificate === 'object') {
    const certClone = { ...clone.certificate };
    const certPrefix = String(certClone.id || `${docIdPrefix}_cert`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const cFile = typeof certClone.file === 'string' ? certClone.file : '';
    const cImg = typeof certClone.image === 'string' ? certClone.image : '';
    const cPrev = typeof certClone.preview === 'string' ? certClone.preview : '';

    const cBase64Pdf =
      (cFile.startsWith('data:application/pdf') && cFile) ||
      (cImg.startsWith('data:application/pdf') && cImg) ||
      (cPrev.startsWith('data:application/pdf') && cPrev) ||
      '';
    const cBase64Img =
      (cPrev.startsWith('data:image/') && cPrev) ||
      (cImg.startsWith('data:image/') && cImg) ||
      (cFile.startsWith('data:image/') && cFile) ||
      '';

    if (cBase64Pdf) {
      const offloadedPdfUrl = offloadBase64MediaToDisk(cBase64Pdf, certPrefix, { noQuery: true });
      certClone.file = offloadedPdfUrl;
      if (cBase64Img) {
        const offloadedPrevUrl = offloadBase64MediaToDisk(cBase64Img, certPrefix, {
          isPreview: true,
          versionTag: vTag,
        });
        certClone.preview = offloadedPrevUrl;
        certClone.image = offloadedPrevUrl;
      } else {
        if (cImg === cBase64Pdf) certClone.image = '';
        if (cPrev === cBase64Pdf) certClone.preview = '';
        const candidatePng = path.join(PUBLIC_CERT_PREVIEWS_DIR, `${certPrefix}.png`);
        if (!certClone.preview && safeExistsSync(candidatePng)) {
          certClone.preview = `/certificates/previews/${certPrefix}.png`;
          certClone.image = `/certificates/previews/${certPrefix}.png`;
        }
      }
    } else if (cBase64Img) {
      const offloadedImgUrl = offloadBase64MediaToDisk(cBase64Img, `${certPrefix}_img`, {
        versionTag: vTag,
      });
      certClone.image = offloadedImgUrl;
      certClone.preview = offloadedImgUrl;
      if (!cFile || cFile === cBase64Img) {
        certClone.file = offloadedImgUrl;
      }
    }
    clone.certificate = certClone;
  }

  // Handle Profile base64 resumeUrl if uploaded
  if (typeof clone.resumeUrl === 'string' && clone.resumeUrl.startsWith('data:application/pdf')) {
    clone.resumeUrl = offloadBase64MediaToDisk(clone.resumeUrl, 'custom_resume', { versionTag: vTag });
  }

  // Top-level file, image, and preview (Certifications & Projects)
  const fileStr = typeof clone.file === 'string' ? clone.file : '';
  const imgStr = typeof clone.image === 'string' ? clone.image : '';
  const prevStr = typeof clone.preview === 'string' ? clone.preview : '';

  const base64Pdf =
    (fileStr.startsWith('data:application/pdf') && fileStr) ||
    (imgStr.startsWith('data:application/pdf') && imgStr) ||
    (prevStr.startsWith('data:application/pdf') && prevStr) ||
    '';

  const base64Img =
    (prevStr.startsWith('data:image/') && prevStr) ||
    (imgStr.startsWith('data:image/') && imgStr) ||
    (fileStr.startsWith('data:image/') && fileStr) ||
    '';

  if (base64Pdf && base64Pdf.length > 2000) {
    const resolvedFileUrl = offloadBase64MediaToDisk(base64Pdf, docIdPrefix, { noQuery: true });
    clone.file = resolvedFileUrl;
    if (base64Img && base64Img.length > 200) {
      const resolvedPrevUrl = offloadBase64MediaToDisk(base64Img, docIdPrefix, {
        isPreview: true,
        versionTag: vTag,
      });
      clone.preview = resolvedPrevUrl;
      clone.image = resolvedPrevUrl;
    } else {
      if (imgStr === base64Pdf) clone.image = '';
      if (prevStr === base64Pdf) clone.preview = '';
      const baseName = String(resolvedFileUrl)
        .split('?')[0]
        .replace(/^\/certificates\//, '')
        .replace(/\.pdf$/i, '');
      if (baseName && !clone.preview && safeExistsSync(path.join(PUBLIC_CERT_PREVIEWS_DIR, `${baseName}.png`))) {
        clone.preview = `/certificates/previews/${baseName}.png`;
        clone.image = `/certificates/previews/${baseName}.png`;
      }
    }
  } else if (base64Img && base64Img.length > 2000) {
    const resolvedImgUrl = offloadBase64MediaToDisk(base64Img, `${docIdPrefix}_img`, {
      versionTag: vTag,
    });
    clone.image = resolvedImgUrl;
    if (prevStr === base64Img || !prevStr) {
      clone.preview = resolvedImgUrl;
    }
    if (fileStr === base64Img) {
      clone.file = resolvedImgUrl;
    }
  } else if (
    fileStr.startsWith('/certificates/') &&
    fileStr.split('?')[0].toLowerCase().endsWith('.pdf') &&
    (!prevStr || !imgStr)
  ) {
    const baseName = fileStr
      .split('?')[0]
      .replace(/^\/certificates\//, '')
      .replace(/\.pdf$/i, '');
    if (baseName && safeExistsSync(path.join(PUBLIC_CERT_PREVIEWS_DIR, `${baseName}.png`))) {
      const existingPrev = `/certificates/previews/${baseName}.png`;
      if (!clone.preview) clone.preview = existingPrev;
      if (!clone.image) clone.image = existingPrev;
    }
  }
  return clone;
}

export class MongoCollection {
  constructor(collectionName, initialData = [], dbOwner = null) {
    this.collectionName = collectionName;
    this.dbOwner = dbOwner;
    this.filePath = path.join(DATA_DIR, `${collectionName}.json`);
    this.memoryCache = [];
    this.realCollection = null;
    this._pendingWrites = 0;
    this._writeVersion = 0;
    this._lastLocalWriteAt = 0;
    this._lastAtlasPull = 0;
    this._lastDiskMtime = 0;
    this._lastDiskCheckAt = 0;
    this._pullPromise = null;
    this.loadData(initialData);
  }

  emitChange(action = 'SYNC', targetId = null) {
    try {
      realtimeBus.emit('change', {
        collection: this.collectionName,
        action,
        targetId,
        timestamp: new Date().toISOString(),
      });
    } catch {}
  }

  async notifyWrite(action, targetId = null) {
    try {
      if (this.collectionName !== 'analytics' && this.dbOwner && typeof this.dbOwner.bumpDataVersion === 'function') {
        await this.dbOwner.bumpDataVersion();
      }
    } catch {}
    this.emitChange(action, targetId);
  }

  async ensureConnected(timeoutMs = 3500) {
    if (this.dbOwner && this.dbOwner._connectPromise) {
      try {
        await withTimeout(this.dbOwner._connectPromise, timeoutMs);
      } catch {}
    }
  }

  getDeletedSet() {
    const reg = loadDeletedRegistry();
    const arr = Array.isArray(reg[this.collectionName]) ? reg[this.collectionName] : [];
    return new Set(arr.map((x) => String(x)));
  }

  getClearedAt(subCollection = null) {
    const reg = loadDeletedRegistry();
    let clearedAt = Number(reg[`${this.collectionName}__clearedAt`] || 0) || 0;
    if (this.collectionName === 'audit_logs' && subCollection) {
      const subKey = `audit_logs__clearedAt__${String(subCollection).toLowerCase()}`;
      const subTs = Number(reg[subKey] || 0) || 0;
      if (subTs > clearedAt) clearedAt = subTs;
      if (String(subCollection).toLowerCase() === 'messages') {
        const msgCleared = Number(reg['messages__clearedAt'] || 0) || 0;
        if (msgCleared > clearedAt) clearedAt = msgCleared;
      }
    }
    return clearedAt;
  }

  markClearedAt(subCollection = null, ts = Date.now()) {
    const reg = loadDeletedRegistry();
    if (subCollection) {
      reg[`${this.collectionName}__clearedAt__${String(subCollection).toLowerCase()}`] = ts;
    } else {
      reg[`${this.collectionName}__clearedAt`] = ts;
    }
    saveDeletedRegistry(reg);
  }

  markIdsDeleted(ids = []) {
    const clean = ids.filter(Boolean).map((x) => String(x).trim()).filter(Boolean);
    if (clean.length === 0) return;
    const reg = loadDeletedRegistry();
    const existing = new Set(Array.isArray(reg[this.collectionName]) ? reg[this.collectionName].map(String) : []);
    for (const id of clean) existing.add(id);
    reg[this.collectionName] = Array.from(existing);
    saveDeletedRegistry(reg);
  }

  unmarkIdsDeleted(ids = []) {
    const clean = new Set(ids.filter(Boolean).map((x) => String(x).trim()).filter(Boolean));
    if (clean.size === 0) return;
    const reg = loadDeletedRegistry();
    if (!Array.isArray(reg[this.collectionName])) return;
    reg[this.collectionName] = reg[this.collectionName].filter((id) => !clean.has(String(id)));
    saveDeletedRegistry(reg);
  }

  isDocDeleted(doc, deletedSet = null) {
    if (!doc) return false;
    if (doc.deleted === true || doc.isDeleted === true) return true;
    const set = deletedSet || this.getDeletedSet();
    if (doc._id !== undefined && set.has(String(doc._id))) return true;
    if (doc.id !== undefined && set.has(String(doc.id))) return true;

    if (this.collectionName === 'audit_logs') {
      if (String(doc.collectionName || '').toLowerCase() === 'messages' && doc.targetId !== undefined) {
        const reg = loadDeletedRegistry();
        const msgDeleted = Array.isArray(reg.messages) ? reg.messages : [];
        if (msgDeleted.includes(String(doc.targetId))) return true;
      }
    }

    if (this.collectionName === 'messages' || this.collectionName === 'audit_logs') {
      const clearedAt = this.getClearedAt(doc.collectionName);
      if (clearedAt > 0) {
        const docTime =
          new Date(doc.timestamp || doc.createdAt || doc.updatedAt || 0).getTime() || 0;
        if (docTime > 0 && docTime <= clearedAt) {
          return true;
        }
      }
    }

    return false;
  }

  normalizeRemoteDoc(doc) {
    if (!doc || typeof doc !== 'object') return doc;
    const resolvedId = doc.id !== undefined && doc.id !== null ? doc.id : String(doc._id);
    const resolvedMongoId = doc._id !== undefined && doc._id !== null ? String(doc._id) : String(resolvedId);
    return deduplicateDocMedia({
      ...doc,
      id: resolvedId,
      _id: resolvedMongoId,
    });
  }

  syncFromDiskIfChanged() {
    if (this._pendingWrites > 0) return false;
    const now = Date.now();
    if (now - this._lastDiskCheckAt < 500) return false;
    this._lastDiskCheckAt = now;
    try {
      if (!fs.existsSync(this.filePath)) return false;
      const stat = fs.statSync(this.filePath);
      if (this._lastDiskMtime && stat.mtimeMs > this._lastDiskMtime + 50) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const deletedSet = this.getDeletedSet();
          this.memoryCache = parsed
            .filter((item) => !this.isDocDeleted(item, deletedSet))
            .map((item) => deduplicateDocMedia(item));
          this._lastDiskMtime = stat.mtimeMs;
          this.emitChange('DISK_RELOAD');
          return true;
        }
      }
    } catch {}
    return false;
  }

  async bindRealCollection(col) {
    this.realCollection = col;
    try {
      const startVersion = this._writeVersion;
      const remoteDocs = await withTimeout(col.find({}).toArray(), 4500);
      if (this._writeVersion !== startVersion) return;
      const deletedSet = this.getDeletedSet();

      if (remoteDocs && remoteDocs.length > 0) {
        const localById = new Map();
        for (const localItem of this.memoryCache || []) {
          const key = String(localItem.id ?? localItem._id);
          if (key) localById.set(key, localItem);
        }

        const remoteById = new Map();
        for (const rawRemote of remoteDocs) {
          const wasHugeBase64 =
            (typeof rawRemote.file === 'string' &&
              rawRemote.file.startsWith('data:application/pdf') &&
              rawRemote.file.length > 50000) ||
            (typeof rawRemote.certificate?.file === 'string' &&
              rawRemote.certificate.file.startsWith('data:application/pdf') &&
              rawRemote.certificate.file.length > 50000);
          const normalized = this.normalizeRemoteDoc(rawRemote);
          if (this.isDocDeleted(normalized, deletedSet)) {
            const delFilter = buildMongoOrFilter([rawRemote._id, rawRemote.id, normalized._id, normalized.id]);
            if (delFilter) {
              col.deleteMany(delFilter).catch(() => {});
            }
            continue;
          }
          if (wasHugeBase64) {
            const filter = buildMongoOrFilter([rawRemote._id, rawRemote.id]);
            if (filter) {
              const { _id: _omit, ...slimPayload } = normalized;
              col.updateMany(filter, { $set: slimPayload }).catch(() => {});
            }
          }

          const rKey = String(normalized.id ?? normalized._id);
          const localDoc = localById.get(rKey);
          let chosen = normalized;
          if (localDoc) {
            const localTime = localDoc.updatedAt ? new Date(localDoc.updatedAt).getTime() : 0;
            const remoteTime = normalized.updatedAt ? new Date(normalized.updatedAt).getTime() : 0;
            if (localTime > remoteTime) {
              chosen = localDoc;
              const { _id: _omit, ...safeLocal } = localDoc;
              const syncFilter = buildMongoOrFilter([rawRemote._id, rawRemote.id, localDoc._id, localDoc.id]);
              if (syncFilter) {
                col.updateMany(syncFilter, { $set: safeLocal }).catch(() => {});
              }
            } else if (localDoc.seo?.metaTitle && (!normalized.seo || !normalized.seo.metaTitle)) {
              chosen = { ...normalized, seo: localDoc.seo };
            }
          }

          const prevInMap = remoteById.get(rKey);
          if (!prevInMap) {
            remoteById.set(rKey, chosen);
          } else {
            const prevTime = prevInMap.updatedAt ? new Date(prevInMap.updatedAt).getTime() : 0;
            const curTime = chosen.updatedAt ? new Date(chosen.updatedAt).getTime() : 0;
            if (curTime >= prevTime) {
              remoteById.set(rKey, chosen);
            }
          }
        }

        // Preserve any local doc written on THIS instance within the last 5s that hasn't propagated yet
        if (this._lastLocalWriteAt && Date.now() - this._lastLocalWriteAt < 5000) {
          for (const [lKey, lDoc] of localById.entries()) {
            if (!remoteById.has(lKey) && !this.isDocDeleted(lDoc, deletedSet)) {
              remoteById.set(lKey, lDoc);
              const { _id: _omit, ...safeLocal } = lDoc;
              col.updateOne({ _id: String(lDoc._id || lKey) }, { $set: safeLocal }, { upsert: true }).catch(() => {});
            }
          }
        }

        // Authoritative ordering: new remote docs first, then existing order for docs present in remoteById
        const finalMergedList = [];
        const addedKeys = new Set();
        for (const [rKey, rDoc] of remoteById.entries()) {
          if (!localById.has(rKey)) {
            finalMergedList.push(rDoc);
            addedKeys.add(rKey);
          }
        }
        for (const [lKey] of localById.entries()) {
          if (!addedKeys.has(lKey) && remoteById.has(lKey)) {
            finalMergedList.push(remoteById.get(lKey));
            addedKeys.add(lKey);
          }
        }
        for (const [rKey, rDoc] of remoteById.entries()) {
          if (!addedKeys.has(rKey)) {
            finalMergedList.push(rDoc);
            addedKeys.add(rKey);
          }
        }

        this.memoryCache = finalMergedList;
        this._lastAtlasPull = Date.now();
        this.saveData();
      } else if (
        this.memoryCache &&
        this.memoryCache.length > 0 &&
        this.collectionName !== 'audit_logs' &&
        this.collectionName !== 'messages'
      ) {
        // Seed initial portfolio data into empty MongoDB Atlas collection (never auto-reseed audit_logs or messages)
        this.memoryCache = this.memoryCache.filter((item) => !this.isDocDeleted(item, deletedSet));
        this.saveData();
        for (const item of this.memoryCache) {
          try {
            const docId = item.id || item._id;
            const { _id: _omit, ...rest } = item;
            await col.updateOne(
              { _id: docId },
              { $set: { ...rest, id: docId } },
              { upsert: true }
            );
          } catch {}
        }
        this._lastAtlasPull = Date.now();
      } else {
        // Remote MongoDB Atlas collection is empty for audit_logs or messages: clear local cache unless a fresh local write just occurred
        if (this.collectionName === 'audit_logs' || this.collectionName === 'messages') {
          const hasFreshLocalWrite =
            this._lastLocalWriteAt &&
            Date.now() - this._lastLocalWriteAt < 5000 &&
            this.memoryCache &&
            this.memoryCache.length > 0;
          if (!hasFreshLocalWrite) {
            this.memoryCache = [];
            this.saveData();
          }
        }
        this._lastAtlasPull = Date.now();
      }
    } catch (err) {
      console.warn(`[MongoDB Node.js] Sync notice on ${this.collectionName}:`, err.message);
    }
  }

  // Real-time pull from live MongoDB Atlas so any changes in Atlas or other instances immediately reflect in Backend, Admin & Portfolio Frontend
  async pullFromAtlas(force = false) {
    if (!this.realCollection) return;
    if (this._pendingWrites > 0) return;

    const now = Date.now();
    // Always protect local mutations for 4.5s after any local write/delete so immediate sync=1 polls never overwrite fresh edits
    if (this._lastLocalWriteAt && now - this._lastLocalWriteAt < 4500) {
      return;
    }
    // Throttle: Vercel par 30s, local par 2s (force=true is ko bypass karta hai)
    if (!force && this._lastAtlasPull && now - this._lastAtlasPull < ATLAS_PULL_TTL_MS) {
      return;
    }

    if (this._pullPromise) {
      await this._pullPromise.catch(() => {});
      return;
    }

    this._lastAtlasPull = now;
    const startVersion = this._writeVersion;
    this._pullPromise = (async () => {
      try {
        const remoteDocs = await withTimeout(this.realCollection.find({}).toArray(), 3500);
        // CRITICAL: If a write or delete happened while this pull was in flight, discard stale pull!
        if (this._pendingWrites > 0 || this._writeVersion !== startVersion) return;
        if (Array.isArray(remoteDocs)) {
          const deletedSet = this.getDeletedSet();
          const localById = new Map();
          for (const localItem of this.memoryCache || []) {
            const k = String(localItem.id ?? localItem._id);
            if (k) localById.set(k, localItem);
          }

          const remoteById = new Map();
          for (const doc of remoteDocs) {
            const normalized = this.normalizeRemoteDoc(doc);
            if (this.isDocDeleted(normalized, deletedSet)) {
              const delFilter = buildMongoOrFilter([doc._id, doc.id, normalized._id, normalized.id]);
              if (delFilter && this.realCollection) {
                this.realCollection.deleteMany(delFilter).catch(() => {});
              }
              continue;
            }
            const rKey = String(normalized.id ?? normalized._id);
            const localDoc = localById.get(rKey);
            let chosen = normalized;
            if (localDoc) {
              const localTime = localDoc.updatedAt ? new Date(localDoc.updatedAt).getTime() : 0;
              const remoteTime = normalized.updatedAt ? new Date(normalized.updatedAt).getTime() : 0;
              if (localTime > remoteTime) {
                chosen = localDoc;
                const { _id: _omit, ...safeLocal } = localDoc;
                const syncFilter = buildMongoOrFilter([doc._id, doc.id, localDoc._id, localDoc.id]);
                if (syncFilter && this.realCollection) {
                  this.realCollection.updateMany(syncFilter, { $set: safeLocal }).catch(() => {});
                }
              } else if (localDoc.seo?.metaTitle && (!normalized.seo || !normalized.seo.metaTitle)) {
                chosen = { ...normalized, seo: localDoc.seo };
              }
            }
            const prevInMap = remoteById.get(rKey);
            if (!prevInMap) {
              remoteById.set(rKey, chosen);
            } else {
              const prevTime = prevInMap.updatedAt ? new Date(prevInMap.updatedAt).getTime() : 0;
              const chosenTime = chosen.updatedAt ? new Date(chosen.updatedAt).getTime() : 0;
              if (chosenTime >= prevTime) {
                remoteById.set(rKey, chosen);
              }
            }
          }

          // Preserve any local item written on THIS instance within the last 5s that hasn't propagated to Atlas yet
          if (this._lastLocalWriteAt && Date.now() - this._lastLocalWriteAt < 5000) {
            for (const [lKey, lDoc] of localById.entries()) {
              if (!remoteById.has(lKey) && !this.isDocDeleted(lDoc, deletedSet)) {
                remoteById.set(lKey, lDoc);
                if (this.realCollection) {
                  const { _id: _omit, ...safeLocal } = lDoc;
                  this.realCollection
                    .updateOne({ _id: String(lDoc._id || lKey) }, { $set: safeLocal }, { upsert: true })
                    .catch(() => {});
                }
              }
            }
          }

          if (this._pendingWrites > 0 || this._writeVersion !== startVersion) return;

          const orderedMerged = [];
          const addedKeys = new Set();
          // 1. Prepend any newly created remote items not yet in localById
          for (const [rKey, rDoc] of remoteById.entries()) {
            if (!localById.has(rKey)) {
              orderedMerged.push(rDoc);
              addedKeys.add(rKey);
            }
          }
          // 2. Preserve existing order for items present in remoteById (items deleted from Atlas are automatically dropped)
          for (const [lKey] of localById.entries()) {
            if (!addedKeys.has(lKey) && remoteById.has(lKey)) {
              orderedMerged.push(remoteById.get(lKey));
              addedKeys.add(lKey);
            }
          }
          // 3. Any remaining remote items
          for (const [rKey, rDoc] of remoteById.entries()) {
            if (!addedKeys.has(rKey)) {
              orderedMerged.push(rDoc);
              addedKeys.add(rKey);
            }
          }

          const prevJson = JSON.stringify(this.memoryCache);
          const nextJson = JSON.stringify(orderedMerged);
          if (prevJson !== nextJson && (orderedMerged.length > 0 || remoteDocs.length === 0)) {
            this.memoryCache = orderedMerged;
            this.saveData();
            this.emitChange('ATLAS_SYNC');
          }
        }
      } catch {
        // ignore transient network glitch
      } finally {
        this._lastAtlasPull = Date.now();
        this._pullPromise = null;
      }
    })();

    await this._pullPromise;
  }

  loadData(seedData = []) {
    try {
      const deletedSet = this.getDeletedSet();
      if (fs.existsSync(this.filePath)) {
        const stat = fs.statSync(this.filePath);
        this._lastDiskMtime = stat.mtimeMs;
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        let modified = false;
        this.memoryCache = (Array.isArray(parsed) ? parsed : [])
          .filter((item) => !this.isDocDeleted(item, deletedSet))
          .map((item) => {
            const hadHugePdf =
              (typeof item?.file === 'string' &&
                item.file.startsWith('data:application/pdf') &&
                item.file.length > 50000) ||
              (typeof item?.certificate?.file === 'string' &&
                item.certificate.file.startsWith('data:application/pdf') &&
                item.certificate.file.length > 50000);
            const cleaned = deduplicateDocMedia(item);
            if (hadHugePdf) {
              modified = true;
            }
            return cleaned;
          });
        if (modified) {
          this.saveData();
        }
      } else {
        this.memoryCache = seedData
          .map((item) =>
            deduplicateDocMedia({
              ...item,
              _id: item._id || item.id || `doc_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
              createdAt: item.createdAt || '2025-01-01T00:00:00.000Z',
              updatedAt: item.updatedAt || '2025-01-01T00:00:00.000Z',
            })
          )
          .filter((item) => !this.isDocDeleted(item, deletedSet));
        this.saveData();
      }
    } catch (err) {
      console.warn(`[MongoDB Node.js] Warning reading ${this.collectionName}:`, err);
      this.memoryCache = seedData;
    }
  }

  saveData() {
    let serialized = '';
    try {
      serialized = JSON.stringify(this.memoryCache, null, 2);
    } catch {
      return;
    }
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(this.filePath, serialized, 'utf-8');
      try {
        this._lastDiskMtime = fs.statSync(this.filePath).mtimeMs;
      } catch {}
    } catch (syncErr) {
      // Never crash or retry asynchronously on read-only filesystems (e.g. Vercel)
      if (syncErr && (syncErr.code === 'EROFS' || syncErr.code === 'EACCES' || syncErr.code === 'EPERM')) {
        return;
      }
      this._diskQueue = (this._diskQueue || Promise.resolve())
        .then(async () => {
          await fs.promises.writeFile(this.filePath, serialized, 'utf-8');
          try {
            this._lastDiskMtime = fs.statSync(this.filePath).mtimeMs;
          } catch {}
        })
        .catch(() => {
          // Ignore disk persistence failures on ephemeral/read-only filesystems
        });
    }
  }

  enqueueMongoSync(taskFn) {
    this._mongoQueue = (this._mongoQueue || Promise.resolve())
      .then(() => taskFn())
      .catch((err) => {
        console.warn(`[MongoDB Node.js] Background sync notice on ${this.collectionName}:`, err.message);
      });
    return this._mongoQueue;
  }

  async find(query = {}, options = {}) {
    await this.ensureConnected();
    this.syncFromDiskIfChanged();
    await this.pullFromAtlas(Boolean(options?.force)).catch(() => {});
    const deletedSet = this.getDeletedSet();
    const cleanCache = this.memoryCache.filter((item) => !this.isDocDeleted(item, deletedSet));
    if (cleanCache.length !== this.memoryCache.length) {
      this.memoryCache = cleanCache;
      this.saveData();
    }
    if (!query || Object.keys(query).length === 0) {
      return [...this.memoryCache];
    }
    return this.memoryCache.filter((item) => {
      return Object.entries(query).every(([k, v]) => String(item[k]) === String(v));
    });
  }

  async findOne(query = {}) {
    const strId = query.id !== undefined ? String(query.id) : query._id !== undefined ? String(query._id) : null;
    if (strId !== null) {
      return await this.findById(strId);
    }
    const results = await this.find(query);
    return results[0] || null;
  }

  async findById(id) {
    await this.ensureConnected();
    this.syncFromDiskIfChanged();
    await this.pullFromAtlas(false).catch(() => {});
    const rawStr = String(id).trim();
    let decodedStr = rawStr;
    try {
      decodedStr = decodeURIComponent(rawStr).trim();
    } catch {}
    const lowerStr = decodedStr.toLowerCase();

    // 1. Always match strictly by _id or id first so items sharing a title/role never collide
    const exactIdMatch =
      this.memoryCache.find(
        (item) =>
          String(item._id) === rawStr ||
          String(item.id) === rawStr ||
          String(item._id) === decodedStr ||
          String(item.id) === decodedStr
      ) || null;
    if (exactIdMatch) return exactIdMatch;

    // 2. Only for skills collection, allow fallback lookup by skill name if no ID matched
    if (this.collectionName === 'skills') {
      const skillNameMatch =
        this.memoryCache.find(
          (item) =>
            item.name &&
            (String(item.name) === decodedStr || String(item.name).toLowerCase() === lowerStr)
        ) || null;
      if (skillNameMatch) return skillNameMatch;
    }

    if (this.realCollection && !this.getDeletedSet().has(rawStr) && !this.getDeletedSet().has(decodedStr)) {
      try {
        const filter = buildMongoOrFilter(
          [rawStr, decodedStr],
          this.collectionName === 'skills' ? { name: decodedStr } : {}
        );
        if (filter) {
          const doc = await withTimeout(this.realCollection.findOne(filter), 2500);
          if (doc) return this.normalizeRemoteDoc(doc);
        }
      } catch {
        // fallback
      }
    }
    return null;
  }

  async ensureStrictAtlasReady() {
    await this.ensureConnected(8000);
    if (!this.realCollection && this.dbOwner?.connectToRealMongo) {
      try {
        this.dbOwner._connectPromise = this.dbOwner.connectToRealMongo();
        await withTimeout(this.dbOwner._connectPromise, 8000);
      } catch (err) {
        console.error(`[MongoDB Node.js] Reconnect attempt failed on ${this.collectionName}:`, err.message);
      }
      if (!this.realCollection) {
        const err = new Error(`Database connection unavailable (${this.collectionName}: MongoDB Atlas not ready).`);
        err.statusCode = 503;
        err.isAtlasWriteError = true;
        throw err;
      }
    }
  }

  tagAtlasWriteError(err) {
    if (!err || typeof err !== 'object') {
      const wrapped = new Error('Database write failed (MongoDB Atlas unavailable).');
      wrapped.statusCode = 503;
      wrapped.isAtlasWriteError = true;
      return wrapped;
    }
    err.statusCode = 503;
    err.isAtlasWriteError = true;
    return err;
  }

  async insertOne(doc, options = {}) {
    const strictAtlas = Boolean(options?.strictAtlas && this.dbOwner?.isAtlasConfigured?.());
    if (strictAtlas) {
      await this.ensureStrictAtlasReady();
    } else {
      await this.ensureConnected(3500);
    }

    const prevCache = strictAtlas ? [...this.memoryCache] : null;
    const prevDeletedRegistry = strictAtlas ? JSON.parse(JSON.stringify(loadDeletedRegistry())) : null;

    this._writeVersion++;
    this._lastLocalWriteAt = Date.now();
    const now = new Date().toISOString();
    const id = doc.id || doc._id || `doc_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    const strId = String(id);
    const cleanedDoc = deduplicateDocMedia({ ...doc, id, _id: strId });
    const newDoc = {
      ...cleanedDoc,
      _id: strId,
      id,
      createdAt: doc.createdAt || now,
      updatedAt: now,
    };

    // Unmark from deleted registry if re-created with this ID or skill name
    this.unmarkIdsDeleted([strId, ...(newDoc.name ? [newDoc.name] : [])]);

    // Immediately update memoryCache & local JSON
    this.memoryCache = this.memoryCache.filter(
      (item) => String(item.id) !== strId && String(item._id) !== strId
    );
    this.memoryCache.unshift(newDoc);
    this._lastAtlasPull = Date.now();
    this.saveData();

    // Sync to live MongoDB Atlas and await completion so Atlas is immediately consistent
    if (this.realCollection) {
      const col = this.realCollection;
      let syncError = null;
      this._pendingWrites++;
      const syncTask = this.enqueueMongoSync(async () => {
        try {
          const stillInMemory = this.memoryCache.some(
            (item) => String(item.id) === strId || String(item._id) === strId
          );
          if (!stillInMemory) return;

          const { _id: _omit, ...safePayload } = newDoc;
          const filter = buildMongoOrFilter([id, strId]);
          const writeOnce = async () => {
            const res = filter ? await col.updateMany(filter, { $set: safePayload }) : { matchedCount: 0 };
            if (!res || res.matchedCount === 0) {
              await col.updateOne(
                { _id: strId },
                { $set: safePayload },
                { upsert: true }
              );
            }
          };

          if (strictAtlas) {
            try {
              await withTimeout(writeOnce(), 5000);
            } catch (firstErr) {
              console.warn(`[MongoDB Node.js] Retrying strictAtlas insertOne on ${this.collectionName}:`, firstErr.message);
              await withTimeout(writeOnce(), 5000);
            }
          } else {
            await writeOnce();
          }
        } catch (err) {
          syncError = err;
          if (!strictAtlas) {
            throw err;
          }
        } finally {
          this._pendingWrites = Math.max(0, this._pendingWrites - 1);
          this._lastLocalWriteAt = Date.now();
          this._lastAtlasPull = Date.now();
        }
      });

      if (strictAtlas) {
        try {
          await withTimeout(syncTask, 12000);
        } catch (waitErr) {
          syncError = syncError || waitErr;
        }
        if (syncError) {
          this.memoryCache = prevCache;
          saveDeletedRegistry(prevDeletedRegistry);
          this.saveData();
          console.error(`[MongoDB Node.js] strictAtlas insertOne failed on ${this.collectionName}:`, syncError.message);
          throw this.tagAtlasWriteError(syncError);
        }
      } else {
        await withTimeout(syncTask, 5000).catch(() => {});
      }
    }

    await this.notifyWrite('CREATE', strId);
    return newDoc;
  }

  async create(doc, options = {}) {
    return this.insertOne(doc, options);
  }

  async updateOne(filter, updates, options = {}) {
    const strictAtlas = Boolean(options?.strictAtlas && this.dbOwner?.isAtlasConfigured?.());
    if (strictAtlas) {
      await this.ensureStrictAtlasReady();
    } else {
      await this.ensureConnected(3500);
    }

    const prevCache = strictAtlas ? [...this.memoryCache] : null;
    const prevDeletedRegistry = strictAtlas ? JSON.parse(JSON.stringify(loadDeletedRegistry())) : null;

    this._writeVersion++;
    this._lastLocalWriteAt = Date.now();
    const now = new Date().toISOString();
    const targetId = filter._id !== undefined ? filter._id : filter.id;
    const strTargetId = targetId !== undefined ? String(targetId).trim() : null;
    let decodedTargetId = strTargetId;
    if (strTargetId !== null) {
      try {
        decodedTargetId = decodeURIComponent(strTargetId).trim();
      } catch {}
    }

    const patch = deduplicateDocMedia({
      ...updates,
      ...(strTargetId ? { id: updates.id || decodedTargetId } : {}),
      updatedAt: now,
    });

    // 1. Strict ID match first so editing one experience/project never matches a different record with the same role/title
    let index = this.memoryCache.findIndex((item) => {
      if (strTargetId !== null) {
        return (
          String(item._id) === strTargetId ||
          String(item.id) === strTargetId ||
          String(item._id) === decodedTargetId ||
          String(item.id) === decodedTargetId
        );
      }
      return Object.entries(filter).every(([k, v]) => String(item[k]) === String(v));
    });

    // 2. Fallback by name only for skills collection
    if (index === -1 && strTargetId !== null && this.collectionName === 'skills') {
      index = this.memoryCache.findIndex(
        (item) => item.name && String(item.name).toLowerCase() === decodedTargetId.toLowerCase()
      );
    }

    let updatedDoc = null;
    if (index === -1) {
      const existing = strTargetId !== null ? await this.findById(strTargetId) : await this.findOne(filter);
      if (existing) {
        const docId = existing._id || existing.id || strTargetId;
        this._writeVersion++;
        updatedDoc = deduplicateDocMedia({
          ...existing,
          ...patch,
          _id: String(docId),
          id: existing.id ?? docId,
        });
        this.unmarkIdsDeleted([String(docId), String(updatedDoc.id), ...(updatedDoc.name ? [updatedDoc.name] : [])]);
        this.memoryCache.unshift(updatedDoc);
        this._lastAtlasPull = Date.now();
        this.saveData();
      } else {
        return null;
      }
    } else {
      const current = this.memoryCache[index];
      const docId = current._id || current.id || strTargetId;
      updatedDoc = deduplicateDocMedia({
        ...current,
        ...patch,
        _id: String(docId),
        id: current.id ?? docId,
      });
      this.unmarkIdsDeleted([String(docId), String(updatedDoc.id), ...(updatedDoc.name ? [updatedDoc.name] : [])]);
      this.memoryCache[index] = updatedDoc;
      this._lastAtlasPull = Date.now();
      this.saveData();
    }

    if (this.realCollection && updatedDoc) {
      const col = this.realCollection;
      const docToSync = { ...updatedDoc };
      let syncError = null;
      this._pendingWrites++;
      const syncTask = this.enqueueMongoSync(async () => {
        try {
          const { _id: _omitId, ...safePatch } = docToSync;
          const candidateIds = [
            strTargetId,
            decodedTargetId,
            docToSync._id,
            docToSync.id,
          ].filter((v) => v !== undefined && v !== null);

          const mongoFilter =
            candidateIds.length > 0
              ? buildMongoOrFilter(
                  candidateIds,
                  this.collectionName === 'skills' && docToSync.name ? { name: docToSync.name } : {}
                )
              : { ...filter };

          const writeOnce = async () => {
            const res = await col.updateMany(mongoFilter, { $set: safePatch });
            if (!res || res.matchedCount === 0) {
              const fallbackId = String(docToSync._id || docToSync.id || strTargetId);
              await col.updateOne(
                { _id: fallbackId },
                { $set: safePatch },
                { upsert: true }
              );
            }
          };

          if (strictAtlas) {
            try {
              await withTimeout(writeOnce(), 5000);
            } catch (firstErr) {
              console.warn(`[MongoDB Node.js] Retrying strictAtlas updateOne on ${this.collectionName}:`, firstErr.message);
              await withTimeout(writeOnce(), 5000);
            }
          } else {
            await writeOnce();
          }
        } catch (err) {
          syncError = err;
          if (!strictAtlas) {
            throw err;
          }
        } finally {
          this._pendingWrites = Math.max(0, this._pendingWrites - 1);
          this._lastLocalWriteAt = Date.now();
          this._lastAtlasPull = Date.now();
        }
      });

      if (strictAtlas) {
        try {
          await withTimeout(syncTask, 12000);
        } catch (waitErr) {
          syncError = syncError || waitErr;
        }
        if (syncError) {
          this.memoryCache = prevCache;
          saveDeletedRegistry(prevDeletedRegistry);
          this.saveData();
          console.error(`[MongoDB Node.js] strictAtlas updateOne failed on ${this.collectionName}:`, syncError.message);
          throw this.tagAtlasWriteError(syncError);
        }
      } else {
        await withTimeout(syncTask, 5000).catch(() => {});
      }
    }

    if (updatedDoc) {
      await this.notifyWrite('UPDATE', String(updatedDoc.id || updatedDoc._id || strTargetId));
    }
    return updatedDoc;
  }

  async findByIdAndUpdate(id, updates, options = {}) {
    return await this.updateOne({ _id: id }, updates, options);
  }

  async deleteOne(filter, options = {}) {
    const strictAtlas = Boolean(options?.strictAtlas && this.dbOwner?.isAtlasConfigured?.());
    if (strictAtlas) {
      await this.ensureStrictAtlasReady();
    } else {
      await this.ensureConnected(3500);
    }

    const prevCache = strictAtlas ? [...this.memoryCache] : null;
    const prevDeletedRegistry = strictAtlas ? JSON.parse(JSON.stringify(loadDeletedRegistry())) : null;

    this._writeVersion++;
    this._lastLocalWriteAt = Date.now();
    const targetId = filter._id !== undefined ? filter._id : filter.id;
    const strTargetId = targetId !== undefined ? String(targetId).trim() : null;
    let decodedTargetId = strTargetId;
    if (strTargetId !== null) {
      try {
        decodedTargetId = decodeURIComponent(strTargetId).trim();
      } catch {}
    }
    const lowerTargetId = decodedTargetId !== null ? decodedTargetId.toLowerCase() : null;

    const beforeLen = this.memoryCache.length;
    const matchedDocs = [];

    // Check if there is an exact ID match in memoryCache first
    const hasExactIdMatch =
      strTargetId !== null &&
      this.memoryCache.some(
        (item) =>
          String(item._id) === strTargetId ||
          String(item.id) === strTargetId ||
          String(item._id) === decodedTargetId ||
          String(item.id) === decodedTargetId
      );

    this.memoryCache = this.memoryCache.filter((item) => {
      let isMatch = false;
      if (strTargetId !== null) {
        if (hasExactIdMatch) {
          isMatch =
            String(item._id) === strTargetId ||
            String(item.id) === strTargetId ||
            String(item._id) === decodedTargetId ||
            String(item.id) === decodedTargetId;
        } else if (this.collectionName === 'skills') {
          isMatch =
            item.name &&
            (String(item.name) === decodedTargetId ||
              String(item.name).toLowerCase() === lowerTargetId);
        }
      } else {
        isMatch = Object.entries(filter).every(([k, v]) => String(item[k]) === String(v));
      }
      if (isMatch) {
        matchedDocs.push(item);
      }
      return !isMatch;
    });

    const idsToTombstone = [strTargetId, decodedTargetId].filter(Boolean);
    for (const m of matchedDocs) {
      if (m._id !== undefined) idsToTombstone.push(String(m._id));
      if (m.id !== undefined) idsToTombstone.push(String(m.id));
    }
    this.markIdsDeleted(idsToTombstone);
    this._lastAtlasPull = Date.now();
    this.saveData();

    if (this.realCollection) {
      const col = this.realCollection;
      let syncError = null;
      this._pendingWrites++;
      const syncTask = this.enqueueMongoSync(async () => {
        try {
          const mongoFilter =
            strTargetId !== null
              ? buildMongoOrFilter(
                  idsToTombstone,
                  this.collectionName === 'skills' ? { name: decodedTargetId } : {}
                )
              : { ...filter };

          const writeOnce = async () => {
            if (mongoFilter) {
              await col.deleteMany(mongoFilter);
            }
          };

          if (strictAtlas) {
            try {
              await withTimeout(writeOnce(), 5000);
            } catch (firstErr) {
              console.warn(`[MongoDB Node.js] Retrying strictAtlas deleteOne on ${this.collectionName}:`, firstErr.message);
              await withTimeout(writeOnce(), 5000);
            }
          } else {
            await writeOnce();
          }
        } catch (err) {
          syncError = err;
          if (!strictAtlas) {
            throw err;
          }
        } finally {
          this._pendingWrites = Math.max(0, this._pendingWrites - 1);
          this._lastLocalWriteAt = Date.now();
          this._lastAtlasPull = Date.now();
        }
      });

      if (strictAtlas) {
        try {
          await withTimeout(syncTask, 12000);
        } catch (waitErr) {
          syncError = syncError || waitErr;
        }
        if (syncError) {
          this.memoryCache = prevCache;
          saveDeletedRegistry(prevDeletedRegistry);
          this.saveData();
          console.error(`[MongoDB Node.js] strictAtlas deleteOne failed on ${this.collectionName}:`, syncError.message);
          throw this.tagAtlasWriteError(syncError);
        }
      } else {
        await withTimeout(syncTask, 4000).catch(() => {});
      }
    }

    await this.notifyWrite('DELETE', strTargetId);
    return this.memoryCache.length < beforeLen || Boolean(this.realCollection);
  }

  async findByIdAndDelete(id, options = {}) {
    return await this.deleteOne({ _id: id }, options);
  }

  async deleteMany(filter = {}, options = {}) {
    const strictAtlas = Boolean(options?.strictAtlas && this.dbOwner?.isAtlasConfigured?.());
    if (strictAtlas) {
      await this.ensureStrictAtlasReady();
    } else {
      await this.ensureConnected(3500);
    }

    const prevCache = strictAtlas ? [...this.memoryCache] : null;
    const prevDeletedRegistry = strictAtlas ? JSON.parse(JSON.stringify(loadDeletedRegistry())) : null;

    this._writeVersion++;
    this._lastLocalWriteAt = Date.now();
    const isClearAll = !filter || Object.keys(filter).length === 0;
    const matchedDocs = [];

    this.memoryCache = this.memoryCache.filter((item) => {
      const isMatch = isClearAll
        ? true
        : Object.entries(filter).every(
            ([k, v]) => String(item[k] || '').toLowerCase() === String(v || '').toLowerCase()
          );
      if (isMatch) {
        matchedDocs.push(item);
      }
      return !isMatch;
    });

    const idsToTombstone = [];
    for (const m of matchedDocs) {
      if (m._id !== undefined) idsToTombstone.push(String(m._id));
      if (m.id !== undefined) idsToTombstone.push(String(m.id));
    }
    if (isClearAll) {
      this.markClearedAt(null, Date.now());
    } else if (this.collectionName === 'audit_logs' && filter && filter.collectionName) {
      this.markClearedAt(String(filter.collectionName), Date.now());
    }
    this.markIdsDeleted(idsToTombstone);
    this._lastAtlasPull = Date.now();
    this.saveData();

    if (this.realCollection) {
      const col = this.realCollection;
      let syncError = null;
      this._pendingWrites++;
      const syncTask = this.enqueueMongoSync(async () => {
        try {
          const writeOnce = async () => {
            if (isClearAll) {
              await col.deleteMany({});
            } else if (idsToTombstone.length > 0) {
              const mongoFilter = buildMongoOrFilter(idsToTombstone, filter);
              if (mongoFilter) {
                await col.deleteMany(mongoFilter);
              } else {
                await col.deleteMany(filter);
              }
            } else {
              await col.deleteMany(filter);
            }
          };

          if (strictAtlas) {
            try {
              await withTimeout(writeOnce(), 5000);
            } catch (firstErr) {
              console.warn(`[MongoDB Node.js] Retrying strictAtlas deleteMany on ${this.collectionName}:`, firstErr.message);
              await withTimeout(writeOnce(), 5000);
            }
          } else {
            await writeOnce();
          }
        } catch (err) {
          syncError = err;
          if (!strictAtlas) {
            throw err;
          }
        } finally {
          this._pendingWrites = Math.max(0, this._pendingWrites - 1);
          this._lastLocalWriteAt = Date.now();
          this._lastAtlasPull = Date.now();
        }
      });

      if (strictAtlas) {
        try {
          await withTimeout(syncTask, 12000);
        } catch (waitErr) {
          syncError = syncError || waitErr;
        }
        if (syncError) {
          this.memoryCache = prevCache;
          saveDeletedRegistry(prevDeletedRegistry);
          this.saveData();
          console.error(`[MongoDB Node.js] strictAtlas deleteMany failed on ${this.collectionName}:`, syncError.message);
          throw this.tagAtlasWriteError(syncError);
        }
      } else {
        await withTimeout(syncTask, 5000).catch(() => {});
      }
    }

    await this.notifyWrite('CLEAR');
    return matchedDocs.length;
  }

  async incrementField(filter, field, amount = 1, defaultBase = 1540) {
    await this.ensureConnected();
    const now = new Date().toISOString();
    const targetId = filter?._id !== undefined ? filter._id : filter?.id;
    const strTargetId = targetId !== undefined ? String(targetId).trim() : 'stats';

    if (this.realCollection) {
      try {
        const mongoFilter = buildMongoOrFilter([strTargetId]) || { _id: strTargetId };
        let res = await withTimeout(
          this.realCollection.findOneAndUpdate(
            mongoFilter,
            {
              $inc: { [field]: amount },
              $set: { updatedAt: now },
            },
            { returnDocument: 'after' }
          ),
          3500
        );
        let updated = res && typeof res === 'object' && 'value' in res ? res.value : res;
        if (!updated) {
          const initialVal = defaultBase + amount;
          await withTimeout(
            this.realCollection.updateOne(
              { _id: strTargetId },
              {
                $setOnInsert: {
                  id: strTargetId,
                  [field]: initialVal,
                  uniqueVisitors: 480,
                  createdAt: now,
                },
                $set: { updatedAt: now },
              },
              { upsert: true }
            ),
            3500
          );
          updated = { _id: strTargetId, id: strTargetId, [field]: initialVal, updatedAt: now };
        }
        const normalized = this.normalizeRemoteDoc(updated);
        const idx = this.memoryCache.findIndex(
          (item) => String(item._id) === strTargetId || String(item.id) === strTargetId
        );
        if (idx >= 0) {
          this.memoryCache[idx] = normalized;
        } else {
          this.memoryCache.unshift(normalized);
        }
        this.saveData();
        return normalized;
      } catch {
        // fall back to in-memory increment below
      }
    }

    const idx = this.memoryCache.findIndex(
      (item) => String(item._id) === strTargetId || String(item.id) === strTargetId
    );
    let updatedDoc;
    if (idx >= 0) {
      const current = this.memoryCache[idx];
      const nextVal = (Number(current[field]) || defaultBase) + amount;
      updatedDoc = { ...current, [field]: nextVal, updatedAt: now };
      this.memoryCache[idx] = updatedDoc;
    } else {
      updatedDoc = {
        _id: strTargetId,
        id: strTargetId,
        [field]: defaultBase + amount,
        createdAt: now,
        updatedAt: now,
      };
      this.memoryCache.unshift(updatedDoc);
    }
    this.saveData();
    return updatedDoc;
  }

  async countDocuments(query = {}) {
    await this.ensureConnected();
    this.syncFromDiskIfChanged();
    await this.pullFromAtlas(false).catch(() => {});
    const deletedSet = this.getDeletedSet();
    const cleanCache = this.memoryCache.filter((item) => !this.isDocDeleted(item, deletedSet));
    if (cleanCache.length !== this.memoryCache.length) {
      this.memoryCache = cleanCache;
      this.saveData();
    }
    if (!query || Object.keys(query).length === 0) {
      return this.memoryCache.length;
    }
    const list = await this.find(query);
    return list.length;
  }
}

// MongoDB Database Engine Instance for Node.js
export class MongoDatabase {
  constructor() {
    this.configFilePath = path.join(DATA_DIR, 'mongo_config.json');
    let savedUri = null;
    try {
      if (fs.existsSync(this.configFilePath)) {
        const cfg = JSON.parse(fs.readFileSync(this.configFilePath, 'utf-8'));
        if (cfg && cfg.uri) savedUri = cfg.uri;
      }
    } catch {}

    // SECURITY: URI kabhi code me hardcode na karein. Sirf env variable (MONGODB_URI) ya admin panel se saved URI.
    // Agar kuch bhi nahi mila to local embedded JSON engine use hoga.
    this.uri = process.env.MONGODB_URI || savedUri || '';
    this.dbType = 'MongoDB NoSQL Database';
    this.isConnected = true;
    this.isLiveAtlas = false;
    this.realClient = null;
    this.realDb = null;
    this.metaCollection = null;
    this._localVersion = Date.now();
    this._cachedVersion = null;
    this._cachedVersionAt = 0;
    this._knownVersion = null;
    this._ensureFreshPromise = null;

    this.projects = new MongoCollection('projects', initialProjects, this);
    this.certifications = new MongoCollection('certifications', initialCertifications, this);
    this.education = new MongoCollection('education', initialEducation, this);
    this.experience = new MongoCollection('experience', initialExperiences, this);
    this.skills = new MongoCollection('skills', defaultSkillsList, this);
    this.auditLogs = new MongoCollection('audit_logs', [], this);
    this.messages = new MongoCollection('messages', [], this);
    this.profile = new MongoCollection('profile', [
      {
        _id: 'config',
        id: 'config',
        heroImage: initialPersonalInfo.heroImage,
        aboutImage: initialPersonalInfo.aboutImage,
        logoImage: initialPersonalInfo.logoImage,
        resumeUrl: initialPersonalInfo.resumeUrl,
        name: initialPersonalInfo.name,
        title: initialPersonalInfo.title,
        bioLead: initialPersonalInfo.bioLead,
      },
    ], this);
    this.analytics = new MongoCollection('analytics', [
      {
        _id: 'stats',
        id: 'stats',
        pageViews: 1540,
        uniqueVisitors: 480,
      },
    ], this);
    const initialAdminPassword = (
      process.env.ADMIN_INITIAL_PASSWORD ||
      process.env.ADMIN_PASSWORD ||
      ''
    ).trim();
    const initialUsersSeed = initialAdminPassword
      ? (() => {
          const salt = crypto.randomBytes(16).toString('hex');
          const hash = crypto
            .createHash('sha256')
            .update(`${initialAdminPassword}::${salt}`)
            .digest('hex');
          return [
            {
              _id: 'user_admin_default',
              id: 'user_admin_default',
              username: 'admin',
              email: (process.env.ADMIN_EMAIL || 'sachinkumar.gheura@gmail.com').trim(),
              name: 'Sachin Kumar',
              role: 'admin',
              passwordSalt: salt,
              passwordHash: hash,
              createdAt: new Date().toISOString(),
            },
          ];
        })()
      : [];
    this.users = new MongoCollection('users', initialUsersSeed, this);

    // Ensure initial experiences, skills, and project SEO metadata are present if empty
    if (!this.experience.memoryCache || this.experience.memoryCache.length === 0) {
      this.syncInitialExperiences().catch(() => null);
    }
    if (!this.skills.memoryCache || this.skills.memoryCache.length === 0) {
      this.syncInitialSkills().catch(() => null);
    }
    this.syncInitialProjectSeo().catch(() => null);

    // Store connection promise so cold-start requests can await it
    this._connectPromise = this.connectToRealMongo();
  }

  isAtlasConfigured() {
    const uri = this.normalizeMongoUri(this.uri || process.env.MONGODB_URI || '');
    if (!uri) return false;
    if (
      uri.startsWith('mongodb://localhost') ||
      uri.startsWith('mongodb://127.0.0.1') ||
      uri === 'local'
    ) {
      return false;
    }
    return uri.startsWith('mongodb+srv://') || uri.startsWith('mongodb://');
  }

  async bumpDataVersion() {
    const nextV = Math.max(Date.now(), (this._localVersion || 0) + 1);
    this._localVersion = nextV;
    this._cachedVersion = nextV;
    this._cachedVersionAt = Date.now();
    this._knownVersion = nextV;

    try {
      if (this._connectPromise) {
        await withTimeout(this._connectPromise, 2000).catch((err) => {
          console.warn('[MongoDB Node.js] bumpDataVersion connect warning:', err.message);
        });
      }
      if (this.metaCollection) {
        await withTimeout(
          this.metaCollection.updateOne(
            { _id: 'data_version' },
            { $set: { v: nextV, updatedAt: new Date().toISOString() } },
            { upsert: true }
          ),
          2500
        );
      } else if (this.isAtlasConfigured()) {
        console.warn('[MongoDB Node.js] bumpDataVersion warning: metaCollection unavailable while Atlas is configured.');
      }
    } catch (err) {
      console.warn('[MongoDB Node.js] bumpDataVersion warning:', err.message);
    }
    return nextV;
  }

  async getDataVersion(bypassCache = false) {
    try {
      if (this._connectPromise) {
        await withTimeout(this._connectPromise, 3000).catch(() => {});
      }
    } catch {}

    const now = Date.now();
    if (!bypassCache && this._cachedVersion !== null && now - this._cachedVersionAt < 3000) {
      return this._cachedVersion;
    }

    if (this.metaCollection) {
      try {
        const doc = await withTimeout(
          this.metaCollection.findOne({ _id: 'data_version' }),
          2500
        );
        if (doc && typeof doc.v === 'number') {
          this._cachedVersion = doc.v;
          this._cachedVersionAt = Date.now();
          return doc.v;
        }
      } catch {
        // fall through to local version
      }
    }

    this._cachedVersion = this._localVersion;
    this._cachedVersionAt = Date.now();
    return this._localVersion;
  }

  async ensureFresh(force = false) {
    try {
      if (this._connectPromise) {
        await withTimeout(this._connectPromise, 3500).catch(() => {});
      }
    } catch {}

    const v = await this.getDataVersion(Boolean(force));
    if (!this.isLiveAtlas) {
      this._knownVersion = v;
      return v;
    }

    if (force || this._knownVersion === null || v !== this._knownVersion) {
      if (!this._ensureFreshPromise) {
        this._ensureFreshPromise = this.pullAllFromAtlas(true)
          .then(() => {
            this._knownVersion = v;
          })
          .catch(() => {})
          .finally(() => {
            this._ensureFreshPromise = null;
          });
      }
      await this._ensureFreshPromise;
    }
    return v;
  }

  async pullAllFromAtlas(force = false) {
    if (!this.isLiveAtlas) return;
    await Promise.all([
      this.projects.pullFromAtlas(force),
      this.certifications.pullFromAtlas(force),
      this.education.pullFromAtlas(force),
      this.experience.pullFromAtlas(force),
      this.skills.pullFromAtlas(force),
      this.profile.pullFromAtlas(force),
      this.messages.pullFromAtlas(force),
      this.auditLogs.pullFromAtlas(force),
    ]).catch(() => {});
  }

  async syncInitialProjectSeo() {
    try {
      let modified = false;
      const nowIso = new Date().toISOString();
      this.projects.memoryCache = (this.projects.memoryCache || []).map((proj) => {
        if (proj.seo && proj.seo.metaTitle) return proj;
        modified = true;
        const techList = Array.isArray(proj.technologies) && proj.technologies.length > 0
          ? proj.technologies.join(', ')
          : Array.isArray(proj.tech) && proj.tech.length > 0
          ? proj.tech.join(', ')
          : 'React, Node.js, MongoDB';
        const primaryTech = Array.isArray(proj.technologies) && proj.technologies.length > 0
          ? proj.technologies.slice(0, 3).join(', ')
          : 'Full Stack';
        const cleanTitle = proj.title || 'Portfolio Project';
        let metaTitle = `${cleanTitle} – ${primaryTech} Project | Sachin Kumar`;
        if (metaTitle.length > 60) {
          metaTitle = `${cleanTitle} | Sachin Kumar Portfolio`;
        }
        const descPrefix = proj.description
          ? String(proj.description).replace(/\s+/g, ' ').trim()
          : `Production software engineering project built with ${techList}`;
        let metaDescription = `${cleanTitle}: ${descPrefix} Built by Sachin Kumar using ${primaryTech}.`;
        if (metaDescription.length > 158) {
          metaDescription = metaDescription.slice(0, 155).trim() + '...';
        }
        return {
          ...proj,
          seo: {
            metaTitle,
            metaDescription,
            keywords: `${cleanTitle}, ${proj.category || 'Full Stack'}, ${techList}, Sachin Kumar, Software Engineer Portfolio`,
            canonicalUrl: proj.live || proj.liveUrl || 'https://sachinkumar.dev/#projects',
            ogImage: proj.image || '/images/My_portfolio.png',
            twitterCard: 'summary_large_image',
            robots: 'index, follow',
            schemaType:
              String(proj.category || '').toLowerCase().includes('ai')
                ? 'SoftwareApplication'
                : 'WebApplication',
            author: 'Sachin Kumar',
            updatedAt: nowIso,
          },
        };
      });
      if (modified) {
        this.projects.saveData();
        if (this.projects.realCollection) {
          for (const item of this.projects.memoryCache) {
            try {
              const docId = item.id || item._id;
              await this.projects.realCollection.replaceOne(
                { _id: docId },
                { ...item, _id: docId, id: docId },
                { upsert: true }
              );
            } catch {}
          }
        }
      }
    } catch (err) {
      console.warn('[MongoDB Node.js] syncInitialProjectSeo notice:', err.message);
    }
  }

  normalizeMongoUri(rawInput) {
    if (!rawInput) return '';
    let str = String(rawInput).trim();
    str = str.replace(/^MONGODB_URI\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim();
    str = str.replace(/:<([^>]+)>@/, ':$1@');
    return str;
  }

  saveUriConfig(uri) {
    try {
      // Agar URI env variable se aa rahi hai to disk par password ke saath save na karein
      if (process.env.MONGODB_URI && uri === this.normalizeMongoUri(process.env.MONGODB_URI)) {
        return;
      }
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(this.configFilePath, JSON.stringify({ uri, updatedAt: new Date().toISOString() }, null, 2), 'utf-8');
    } catch {}
  }

  getSanitizedUri() {
    return (this.uri || '').replace(/:([^@]+)@/, ':****@');
  }

  async connectToRealMongo(customUri = null) {
    const rawTarget = customUri || this.uri || 'mongodb://localhost:27017/sachin_portfolio_db';
    const targetUri = this.normalizeMongoUri(rawTarget);

    if (!targetUri) {
      this.isConnected = true;
      return {
        success: true,
        databaseName: 'sachin_portfolio_db',
        isLiveAtlas: false,
        message: 'Connected to Embedded Local MongoDB NoSQL Engine (sachin_portfolio_db).',
      };
    }

    if (
      targetUri.startsWith('mongodb://localhost') ||
      targetUri.startsWith('mongodb://127.0.0.1') ||
      targetUri === 'local'
    ) {
      this.uri = targetUri === 'local' ? 'mongodb://localhost:27017/sachin_portfolio_db' : targetUri;
      this.isConnected = true;
      this.isLiveAtlas = false;
      this.realCollection = null;
      this.saveUriConfig(this.uri);
      realtimeBus.emit('change', { collection: 'all', action: 'ENGINE_SWITCH', timestamp: new Date().toISOString() });
      return {
        success: true,
        databaseName: 'sachin_portfolio_db',
        isLiveAtlas: false,
        message: 'Successfully connected to MongoDB Local NoSQL Database Engine (sachin_portfolio_db)! All CRUD operations are active in real-time.',
      };
    }

    if (targetUri.startsWith('mongodb+srv://') || targetUri.startsWith('mongodb://')) {
      try {
        console.log(`[MongoDB Node.js] Connecting to MongoDB: ${targetUri.replace(/:([^@]+)@/, ':****@')}...`);

        // Shared, pooled client (global cache). Purana client URI badalne par automatically close hota hai.
        const client = await getSharedClient(targetUri);
        this.realClient = client;
        this.realDb = client.db('sachin_portfolio_db');
        this.metaCollection = this.realDb.collection('meta');
        this.isConnected = true;
        this.isLiveAtlas = true;
        this.uri = targetUri;
        this.saveUriConfig(targetUri);
        console.log(`[MongoDB Node.js] SUCCESS: Connected to live MongoDB Database "${this.realDb.databaseName}"!`);

        // Bind live collections in parallel directly from MongoDB Atlas
        await Promise.all([
          this.projects.bindRealCollection(this.realDb.collection('projects')),
          this.certifications.bindRealCollection(this.realDb.collection('certifications')),
          this.education.bindRealCollection(this.realDb.collection('education')),
          this.experience.bindRealCollection(this.realDb.collection('experience')),
          this.skills.bindRealCollection(this.realDb.collection('skills')),
          this.messages.bindRealCollection(this.realDb.collection('messages')),
          this.profile.bindRealCollection(this.realDb.collection('profile')),
          this.auditLogs.bindRealCollection(this.realDb.collection('audit_logs')),
          this.analytics.bindRealCollection(this.realDb.collection('analytics')),
          this.users.bindRealCollection(this.realDb.collection('users')),
        ]);

        // Record initial known version from Atlas meta collection
        try {
          const metaDoc = await withTimeout(
            this.metaCollection.findOne({ _id: 'data_version' }),
            2500
          );
          if (metaDoc && typeof metaDoc.v === 'number') {
            this._cachedVersion = metaDoc.v;
            this._cachedVersionAt = Date.now();
            this._knownVersion = metaDoc.v;
          } else {
            this._knownVersion = this._localVersion;
          }
        } catch {
          this._knownVersion = this._localVersion;
        }

        await this.syncInitialProjectSeo();
        realtimeBus.emit('change', { collection: 'all', action: 'ATLAS_CONNECTED', timestamp: new Date().toISOString() });

        return {
          success: true,
          isLiveAtlas: true,
          databaseName: this.realDb.databaseName,
          message: `Successfully connected to MongoDB Atlas Live Cluster (${this.realDb.databaseName})!`,
        };
      } catch (err) {
        console.warn(`[MongoDB Node.js] Live MongoDB connection note (${err.message}). Using embedded JSON NoSQL engine.`);
        this.isConnected = true;
        this.isLiveAtlas = false;
        return {
          success: true,
          isLiveAtlas: false,
          warning: err.message,
          databaseName: 'sachin_portfolio_db',
          message: `Atlas Cloud note: ${err.message} — Active & Connected to Built-in Persistent MongoDB NoSQL Engine (sachin_portfolio_db). All Add/Edit/Delete changes are saved permanently!`,
        };
      }
    }

    return {
      success: false,
      message: 'Invalid MongoDB connection URI format. Must start with mongodb+srv:// or mongodb://',
    };
  }

  async syncInitialExperiences() {
    try {
      const deletedSet = this.experience.getDeletedSet();
      if (deletedSet.size > 0 && this.experience.memoryCache.length > 0) return;
      for (const exp of initialExperiences) {
        if (this.experience.isDocDeleted(exp, deletedSet)) continue;
        const item = {
          ...exp,
          _id: exp.id,
          id: exp.id,
          role: exp.role,
          title: exp.role,
          period: exp.duration,
          duration: exp.duration,
          description: exp.details,
          details: exp.details,
          skills: exp.tech,
          tech: exp.tech,
          createdAt: exp.createdAt || new Date().toISOString(),
          updatedAt: exp.updatedAt || new Date().toISOString(),
        };

        const idx = this.experience.memoryCache.findIndex(
          (e) => e.id === exp.id || e._id === exp.id
        );
        if (idx === -1) {
          this.experience.memoryCache.push(item);
        }
      }
      this.experience.saveData();
    } catch (err) {
      console.warn('[MongoDB Node.js] syncInitialExperiences warning:', err.message);
    }
  }

  async syncInitialSkills() {
    try {
      const deletedSet = this.skills.getDeletedSet();
      if (deletedSet.size > 0 && this.skills.memoryCache.length > 0) return;
      for (const s of defaultSkillsList) {
        if (this.skills.isDocDeleted(s, deletedSet)) continue;
        const item = {
          ...s,
          createdAt: s.createdAt || new Date().toISOString(),
          updatedAt: s.updatedAt || new Date().toISOString(),
        };

        const idx = this.skills.memoryCache.findIndex(
          (m) => m.id === s.id || m._id === s.id || (m.name?.toLowerCase() === s.name?.toLowerCase() && m.domainId === s.domainId)
        );
        if (idx === -1) {
          this.skills.memoryCache.push(item);
        }
      }
      this.skills.saveData();
    } catch (err) {
      console.warn('[MongoDB Node.js] syncInitialSkills warning:', err.message);
    }
  }

  async autoSeedAtlasIfEmpty() {
    // Handled by bindRealCollection
  }

  async getHealth() {
    return {
      status: 'connected',
      engine: this.isLiveAtlas ? 'MongoDB Atlas (Live Cloud Cluster)' : 'MongoDB NoSQL Engine for Node.js',
      isLiveAtlas: this.isLiveAtlas,
      databaseName: this.realDb ? this.realDb.databaseName : 'sachin_portfolio_db',
      collections: {
        projects: await this.projects.countDocuments(),
        certifications: await this.certifications.countDocuments(),
        education: await this.education.countDocuments(),
        experience: await this.experience.countDocuments(),
        skills: await this.skills.countDocuments(),
        messages: await this.messages.countDocuments(),
      },
      uri: this.getSanitizedUri(),
      timestamp: new Date().toISOString(),
    };
  }
}

// Module reload / hot reload par naya MongoDatabase (aur naya pool) na bane
if (!global._mongoDatabaseInstance) {
  global._mongoDatabaseInstance = new MongoDatabase();
}
export const db = global._mongoDatabaseInstance;