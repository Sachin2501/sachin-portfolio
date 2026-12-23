import { db } from '../db/database.js';

export const ProjectModel = {
  find: (query = {}) => db.projects.find(query),
  findById: (id) => db.projects.findById(id),
  create: (doc, options = {}) => db.projects.create(doc, options),
  findByIdAndUpdate: (id, updates, options = {}) => db.projects.findByIdAndUpdate(id, updates, options),
  findByIdAndDelete: (id, options = {}) => db.projects.findByIdAndDelete(id, options),
  deleteMany: (query = {}, options = {}) => db.projects.deleteMany(query, options),
  countDocuments: (query = {}) => db.projects.countDocuments(query),
};

export const CertificationModel = {
  find: (query = {}) => db.certifications.find(query),
  findById: (id) => db.certifications.findById(id),
  create: (doc, options = {}) => db.certifications.create(doc, options),
  updateOne: (filter, updates, options = {}) => db.certifications.updateOne(filter, updates, options),
  findByIdAndUpdate: (id, updates, options = {}) => db.certifications.findByIdAndUpdate(id, updates, options),
  findByIdAndDelete: (id, options = {}) => db.certifications.findByIdAndDelete(id, options),
  deleteMany: (query = {}, options = {}) => db.certifications.deleteMany(query, options),
  countDocuments: (query = {}) => db.certifications.countDocuments(query),
};

export const EducationModel = {
  find: (query = {}) => db.education.find(query),
  findById: (id) => db.education.findById(id),
  create: (doc, options = {}) => db.education.create(doc, options),
  findByIdAndUpdate: (id, updates, options = {}) => db.education.findByIdAndUpdate(id, updates, options),
  findByIdAndDelete: (id, options = {}) => db.education.findByIdAndDelete(id, options),
  deleteMany: (query = {}, options = {}) => db.education.deleteMany(query, options),
  countDocuments: (query = {}) => db.education.countDocuments(query),
};

export const ExperienceModel = {
  find: (query = {}) => db.experience.find(query),
  findById: (id) => db.experience.findById(id),
  create: (doc, options = {}) => db.experience.create(doc, options),
  findByIdAndUpdate: (id, updates, options = {}) => db.experience.findByIdAndUpdate(id, updates, options),
  findByIdAndDelete: (id, options = {}) => db.experience.findByIdAndDelete(id, options),
  deleteMany: (query = {}, options = {}) => db.experience.deleteMany(query, options),
  countDocuments: (query = {}) => db.experience.countDocuments(query),
};

export const SkillModel = {
  find: (query = {}) => db.skills.find(query),
  findById: (id) => db.skills.findById(id),
  create: (doc, options = {}) => db.skills.create(doc, options),
  findByIdAndUpdate: (id, updates, options = {}) => db.skills.findByIdAndUpdate(id, updates, options),
  findByIdAndDelete: (id, options = {}) => db.skills.findByIdAndDelete(id, options),
  deleteMany: (query = {}, options = {}) => db.skills.deleteMany(query, options),
  countDocuments: (query = {}) => db.skills.countDocuments(query),
};

export const MessageModel = {
  find: (query = {}, options = {}) => db.messages.find(query, options),
  findById: (id) => db.messages.findById(id),
  create: (doc, options = {}) => db.messages.create(doc, options),
  findByIdAndUpdate: (id, updates, options = {}) => db.messages.findByIdAndUpdate(id, updates, options),
  findByIdAndDelete: (id, options = {}) => db.messages.findByIdAndDelete(id, options),
  deleteMany: (query = {}, options = {}) => db.messages.deleteMany(query, options),
  countDocuments: (query = {}) => db.messages.countDocuments(query),
};

export const ProfileModel = {
  get: async () => {
    const all = await db.profile.find();
    if (!Array.isArray(all) || all.length === 0) return null;
    // Prefer the canonical 'config' document, or the most recently updated document
    const configDocs = all.filter((p) => p.id === 'config' || String(p._id) === 'config');
    const pool = configDocs.length > 0 ? configDocs : all;
    const sorted = [...pool].sort(
      (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    );
    return sorted[0] || null;
  },
  update: async (updates, options = {}) => {
    const all = await db.profile.find();
    const existing =
      all.find((p) => p.id === 'config' || String(p._id) === 'config') ||
      all[0] ||
      null;

    // Remove any duplicate non-config profile documents so get() is always deterministic
    if (Array.isArray(all) && all.length > 1) {
      for (const doc of all) {
        const docId = String(doc.id || doc._id || '');
        if (docId && docId !== 'config' && doc !== existing) {
          await db.profile.findByIdAndDelete(docId).catch(() => {});
        }
      }
    }

    const cleanUpdates = { ...updates };
    delete cleanUpdates._id;
    for (const mediaKey of ['heroImage', 'aboutImage', 'logoImage', 'resumeUrl']) {
      if (
        typeof cleanUpdates[mediaKey] === 'string' &&
        cleanUpdates[mediaKey].includes('/api/profile/media/')
      ) {
        if (existing && existing[mediaKey]) {
          cleanUpdates[mediaKey] = existing[mediaKey];
        } else {
          delete cleanUpdates[mediaKey];
        }
      }
    }

    if (existing) {
      const targetId = existing.id || existing._id || 'config';
      const updated = await db.profile.findByIdAndUpdate(targetId, {
        ...existing,
        ...cleanUpdates,
        id: 'config',
        updatedAt: new Date().toISOString(),
      }, options);
      if (updated) return updated;
    }
    return db.profile.create({
      ...(existing || {}),
      ...cleanUpdates,
      id: 'config',
      _id: 'config',
      updatedAt: new Date().toISOString(),
    }, options);
  },
};

export const UserModel = {
  find: (query = {}) => db.users.find(query),
  findOne: (query) => db.users.findOne(query),
  findById: (id) => db.users.findById(id),
  create: (doc) => db.users.create(doc),
  findByIdAndUpdate: (id, updates) => db.users.findByIdAndUpdate(id, updates),
  findByIdAndDelete: (id) => db.users.findByIdAndDelete(id),
  countDocuments: (query = {}) => db.users.countDocuments(query),
};

export const AuditLogModel = {
  find: (query = {}, options = {}) => db.auditLogs.find(query, options),
  findById: (id) => db.auditLogs.findById(id),
  create: (doc, options = {}) => db.auditLogs.create(doc, options),
  countDocuments: (query = {}) => db.auditLogs.countDocuments(query),
  findByIdAndDelete: (id) => db.auditLogs.findByIdAndDelete(id),
  deleteMany: (query = {}) => db.auditLogs.deleteMany ? db.auditLogs.deleteMany(query) : null,
};

