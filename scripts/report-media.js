import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_STORAGE_DIR = path.join(ROOT_DIR, 'data-storage');

const FIELDS_TO_CHECK = ['file', 'fileUrl', 'image', 'preview', 'link', 'resumeUrl'];

function isLegacyMediaValue(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return lower.startsWith('data:') || trimmed.startsWith('/certificates/');
}

function summarizeValue(val) {
  const trimmed = String(val || '').trim();
  if (trimmed.toLowerCase().startsWith('data:')) {
    const header = trimmed.slice(0, trimmed.indexOf(',') > 0 ? trimmed.indexOf(',') : 48);
    return `${header} (${Math.round(trimmed.length / 1024)} KB base64)`;
  }
  return trimmed.slice(0, 120);
}

function scanCollection(collectionName, docs = []) {
  const findings = [];
  for (const doc of docs) {
    if (!doc || typeof doc !== 'object') continue;
    const id = String(doc.id ?? doc._id ?? 'unknown');
    const label = doc.title || doc.name || doc.originalName || id;
    const flaggedFields = [];

    for (const field of FIELDS_TO_CHECK) {
      if (isLegacyMediaValue(doc[field])) {
        flaggedFields.push({ field, preview: summarizeValue(doc[field]) });
      }
    }

    if (doc.resume && typeof doc.resume === 'object') {
      for (const field of ['fileUrl', 'file', 'image', 'preview', 'link']) {
        if (isLegacyMediaValue(doc.resume[field])) {
          flaggedFields.push({ field: `resume.${field}`, preview: summarizeValue(doc.resume[field]) });
        }
      }
    }

    if (flaggedFields.length > 0) {
      findings.push({ collection: collectionName, id, label, flaggedFields });
    }
  }
  return findings;
}

function readLocalJson(fileName) {
  const filePath = path.join(DATA_STORAGE_DIR, fileName);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function main() {
  const uri = (process.env.MONGODB_URI || '').trim();
  let certDocs = [];
  let profileDocs = [];
  let sourceLabel = '';
  let client = null;

  try {
    if (uri && !uri.includes('localhost') && !uri.includes('127.0.0.1')) {
      client = new MongoClient(uri, { maxPoolSize: 1, serverSelectionTimeoutMS: 8000 });
      await client.connect();
      const db = client.db();
      certDocs = await db.collection('certifications').find({}).toArray();
      profileDocs = await db.collection('profile').find({}).toArray();
      sourceLabel = `MongoDB Atlas (${db.databaseName})`;
    } else {
      certDocs = readLocalJson('certifications.json');
      profileDocs = readLocalJson('profile.json');
      sourceLabel = 'Local data-storage/ JSON (MONGODB_URI not set)';
    }

    const findings = [
      ...scanCollection('certifications', certDocs),
      ...scanCollection('profile', profileDocs),
    ];

    console.log(`\n=== Read-Only Media Link Report (${sourceLabel}) ===`);
    console.log(`Scanned: ${certDocs.length} certification(s), ${profileDocs.length} profile document(s).`);

    if (findings.length === 0) {
      console.log('OK: Zero legacy "data:" or "/certificates/" links found.\n');
      return;
    }

    console.log(`Found ${findings.length} document(s) requiring re-upload to Cloudinary:\n`);
    for (const item of findings) {
      console.log(`- [${item.collection}] ${item.label} (id: ${item.id})`);
      for (const f of item.flaggedFields) {
        console.log(`    ${f.field}: ${f.preview}`);
      }
    }
    console.log('\nRead-only report complete. No database records were modified.\n');
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('[report-media] Error:', err.message);
  process.exit(1);
});
