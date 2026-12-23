import { Router } from 'express';
import { MessageModel } from '../models/index.js';
import { db } from '../db/database.js';
import { recordAuditLog } from '../services/auditLogger.js';
import { authenticateAdmin, extractClientDeletedSet } from '../middleware/auth.js';

export const contactRouter = Router();

function sendContactError(res, err) {
  const isAtlasError = Boolean(err?.isAtlasWriteError || err?.statusCode === 503);
  const status = isAtlasError ? 503 : err?.statusCode || 500;
  const error = isAtlasError
    ? err?.message || 'Database write failed (MongoDB Atlas unavailable). Please try again.'
    : err?.message || 'Internal server error.';
  return res.status(status).json({ success: false, error });
}

// GET all contact messages from MongoDB (restricted to authenticated admin sessions, sorted newest first)
contactRouter.get('/messages', authenticateAdmin, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const clientDeletedSet = extractClientDeletedSet(req);
    const messages = await MessageModel.find({}, { force: true });
    const deletedSet = db.messages.getDeletedSet();

    const filtered = Array.isArray(messages)
      ? messages.filter((m) => {
          if (!m) return false;
          if (db.messages.isDocDeleted(m, deletedSet)) return false;
          const mId = String(m.id ?? m._id ?? '');
          const mMongoId = String(m._id ?? m.id ?? '');
          if (clientDeletedSet.has(mId) || clientDeletedSet.has(mMongoId)) return false;
          return true;
        })
      : [];

    const sorted = [...filtered].sort((a, b) => {
      const tA = new Date(a.timestamp || a.createdAt || 0).getTime() || 0;
      const tB = new Date(b.timestamp || b.createdAt || 0).getTime() || 0;
      return tB - tA;
    });

    res.json({
      success: true,
      count: sorted.length,
      messages: sorted,
      data: sorted,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FORMSPREE_ID_REGEX = /^[a-zA-Z0-9]{6,24}$/;
const ALLOWED_FORMSPREE_HOSTS = new Set(['formspree.io', 'www.formspree.io']);
const FORMSPREE_TIMEOUT_MS = 10000;

function stripWrappingQuotes(value) {
  const trimmed = String(value ?? '').trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function getFormspreeConfig() {
  const raw = stripWrappingQuotes(process.env.FORMSPREE_ENDPOINT || '');
  if (!raw) {
    return {
      configured: false,
      valid: false,
      url: null,
      host: null,
      maskedEndpoint: null,
      error: 'FORMSPREE_ENDPOINT is not configured on the server.',
    };
  }

  // Allow pasting either the raw Formspree form ID or the full https://formspree.io/f/<id> URL
  const candidate = FORMSPREE_ID_REGEX.test(raw) ? `https://formspree.io/f/${raw}` : raw;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      configured: true,
      valid: false,
      url: null,
      host: null,
      maskedEndpoint: null,
      error: 'FORMSPREE_ENDPOINT is not a valid URL. Expected https://formspree.io/f/<form_id>.',
    };
  }

  if (parsed.protocol !== 'https:' || !ALLOWED_FORMSPREE_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      configured: true,
      valid: false,
      url: null,
      host: parsed.hostname || null,
      maskedEndpoint: null,
      error: 'FORMSPREE_ENDPOINT must use https://formspree.io/f/<form_id>.',
    };
  }

  if (!/^\/f\/[a-zA-Z0-9_-]+\/?$/.test(parsed.pathname)) {
    return {
      configured: true,
      valid: false,
      url: null,
      host: parsed.hostname,
      maskedEndpoint: null,
      error: 'FORMSPREE_ENDPOINT path must look like /f/<form_id> (do not use your email address).',
    };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  const formId = normalizedPath.slice(3);
  const maskedId = formId.length > 3 ? `${'•'.repeat(Math.max(4, formId.length - 3))}${formId.slice(-3)}` : '•••';

  return {
    configured: true,
    valid: true,
    url: `https://formspree.io${normalizedPath}`,
    host: 'formspree.io',
    maskedEndpoint: `https://formspree.io/f/${maskedId}`,
    error: null,
  };
}

function getSafeOriginFromRequest(req) {
  const candidates = [req?.headers?.origin, req?.headers?.referer];
  for (const raw of candidates) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed origin/referer header
    }
  }
  return null;
}

// GET /api/contact/email-status — Admin-only safe diagnostic check for FORMSPREE_ENDPOINT
contactRouter.get('/email-status', authenticateAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const config = getFormspreeConfig();
  return res.json({
    success: true,
    configured: config.configured,
    valid: config.valid,
    host: config.host,
    maskedEndpoint: config.maskedEndpoint,
    error: config.error,
  });
});

async function forwardInquiryToEmail({ name, email, subject, message, inquiryType, origin }) {
  const config = getFormspreeConfig();
  if (!config.valid || !config.url) {
    console.warn(`[Email Service] Skipping Formspree forward: ${config.error}`);
    return {
      sent: false,
      error: config.error,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FORMSPREE_TIMEOUT_MS);

  try {
    const typeLabel = String(inquiryType || 'general').toUpperCase();
    const formattedSubject = `[${typeLabel}] ${subject} - from ${name}`;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'PortfolioContactForwarder/1.0',
    };
    if (origin) {
      headers.Origin = origin;
      headers.Referer = `${origin}/`;
    }

    const response = await fetch(config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name,
        email,
        subject: formattedSubject,
        inquiryType: inquiryType || 'general',
        message,
        _replyto: email,
        _subject: formattedSubject,
      }),
      signal: controller.signal,
    });

    const rawText = await response.text().catch(() => '');
    let parsedJson = null;
    if (rawText) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        parsedJson = null;
      }
    }

    if (response.ok && parsedJson?.ok !== false) {
      console.log(`[Email Service] Inquiry forwarded via Formspree (${config.maskedEndpoint}) for: ${email}`);
      return {
        sent: true,
        status: response.status,
        error: null,
      };
    }

    const detail =
      (Array.isArray(parsedJson?.errors) && parsedJson.errors.length > 0
        ? parsedJson.errors
            .map((e) => e?.message || e?.code)
            .filter(Boolean)
            .join('; ')
        : null) ||
      parsedJson?.error ||
      `Formspree rejected the request (HTTP ${response.status}).`;

    console.warn(
      `[Email Service] Formspree failed (${response.status}) at ${config.maskedEndpoint}: ${detail}`
    );
    return {
      sent: false,
      status: response.status,
      error: detail,
    };
  } catch (err) {
    const reason =
      err?.name === 'AbortError'
        ? 'Formspree request timed out.'
        : err?.message || 'Network error contacting Formspree.';
    console.warn(`[Email Service] Failed to forward inquiry to Formspree (${config.maskedEndpoint}):`, reason);
    return {
      sent: false,
      error: reason,
    };
  } finally {
    clearTimeout(timer);
  }
}

// POST new inquiry into MongoDB + Forward to Email (awaited so Vercel serverless never kills the fetch)
contactRouter.post('/', async (req, res) => {
  const { name, email, subject, message, inquiryType, emailAlreadySent, skipEmail } = req.body || {};

  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof email !== 'string' ||
    !email.trim() ||
    typeof message !== 'string' ||
    !message.trim()
  ) {
    return res.status(400).json({
      success: false,
      error: 'Name, email, and message are required fields.',
    });
  }

  const cleanName = name.trim().slice(0, 120);
  const cleanEmail = email.trim().slice(0, 254);
  const cleanSubject =
    typeof subject === 'string' && subject.trim()
      ? subject.trim().slice(0, 200)
      : 'Portfolio Contact Inquiry';
  const cleanMessage = message.trim().slice(0, 10000);
  const cleanType =
    typeof inquiryType === 'string' && inquiryType.trim()
      ? inquiryType.trim().slice(0, 40)
      : 'General';

  if (!EMAIL_REGEX.test(cleanEmail)) {
    return res.status(400).json({
      success: false,
      error: 'Please provide a valid email address.',
    });
  }

  const requestOrigin = getSafeOriginFromRequest(req);
  const shouldForward = !Boolean(emailAlreadySent) && !Boolean(skipEmail);

  try {
    // Deduplicate repeated automated submissions with identical email + subject + message
    const existingMessages = await MessageModel.find({});
    const duplicate = Array.isArray(existingMessages)
      ? existingMessages.find(
          (m) =>
            String(m.email || '').toLowerCase() === cleanEmail.toLowerCase() &&
            String(m.subject || '').toLowerCase() === cleanSubject.toLowerCase() &&
            String(m.message || '').trim() === cleanMessage
        )
      : null;

    if (duplicate) {
      let emailSent = Boolean(duplicate.emailSent);
      let emailError = duplicate.emailError || null;

      // If the prior identical submission never succeeded in sending email, retry forwarding now
      if (!emailSent && shouldForward) {
        const retryResult = await forwardInquiryToEmail({
          name: cleanName,
          email: cleanEmail,
          subject: cleanSubject,
          message: cleanMessage,
          inquiryType: cleanType,
          origin: requestOrigin,
        });
        emailSent = retryResult.sent;
        emailError = retryResult.sent ? null : retryResult.error;
        const dupId = duplicate._id || duplicate.id;
        if (dupId) {
          await MessageModel.findByIdAndUpdate(dupId, {
            emailSent,
            emailError,
          }).catch(() => null);
        }
        duplicate.emailSent = emailSent;
        duplicate.emailError = emailError;
      }

      return res.status(200).json({
        success: true,
        deduplicated: true,
        emailSent,
        emailError,
        message: emailSent
          ? 'Message already received and forwarded to email.'
          : 'Message already saved, though email forwarding could not be completed.',
        entry: duplicate,
        data: duplicate,
      });
    }

    const nowIso = new Date().toISOString();
    const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const newDoc = await MessageModel.create({
      _id: msgId,
      id: msgId,
      name: cleanName,
      email: cleanEmail,
      subject: cleanSubject,
      message: cleanMessage,
      inquiryType: cleanType,
      emailSent: Boolean(emailAlreadySent),
      emailError: null,
      timestamp: nowIso,
      createdAt: nowIso,
      status: 'unread',
    }, { strictAtlas: true });

    await recordAuditLog({
      req,
      action: 'CREATE',
      collectionName: 'messages',
      targetId: newDoc._id || newDoc.id,
      targetTitle: `${cleanName} — ${cleanSubject}`,
      before: null,
      after: newDoc,
    });

    // Await Formspree forwarding before sending the response so Vercel serverless functions
    // do not freeze/terminate the outbound request before delivery completes.
    let emailSent = Boolean(emailAlreadySent);
    let emailError = null;
    if (shouldForward) {
      const emailResult = await forwardInquiryToEmail({
        name: cleanName,
        email: cleanEmail,
        subject: cleanSubject,
        message: cleanMessage,
        inquiryType: cleanType,
        origin: requestOrigin,
      });
      emailSent = emailResult.sent;
      emailError = emailResult.sent ? null : emailResult.error;
      await MessageModel.findByIdAndUpdate(msgId, {
        emailSent,
        emailError,
      }).catch(() => null);
      if (newDoc && typeof newDoc === 'object') {
        newDoc.emailSent = emailSent;
        newDoc.emailError = emailError;
      }
    }

    console.log(
      `[MongoDB] New inquiry saved to 'messages' collection: ${cleanEmail} (${cleanName}) | emailSent=${emailSent}`
    );
    return res.status(201).json({
      success: true,
      emailSent,
      emailError,
      message: emailSent
        ? 'Message delivered to email and saved to MongoDB.'
        : 'Message saved to MongoDB, but email forwarding failed.',
      entry: newDoc,
      data: newDoc,
    });
  } catch (err) {
    return sendContactError(res, err);
  }
});

// PATCH / PUT mark inquiry as read in MongoDB
const markMessageReadHandler = async (req, res) => {
  const id = decodeURIComponent(req.params.id || '').trim();
  try {
    const existing = await MessageModel.findById(id);
    const updated = await MessageModel.findByIdAndUpdate(id, {
      status: 'read',
      readAt: new Date().toISOString(),
    }, { strictAtlas: true });
    if (updated) {
      await recordAuditLog({
        req,
        action: 'UPDATE',
        collectionName: 'messages',
        targetId: updated.id || updated._id || id,
        targetTitle: `${existing?.name || updated.name || 'Inquiry'} — ${existing?.subject || updated.subject || 'Portfolio Contact Inquiry'}`,
        before: existing,
        after: updated,
        modifiedFields: ['status', 'readAt'],
      });
      return res.json({ success: true, message: updated, data: updated });
    }
    return res.status(404).json({ success: false, error: 'Message not found' });
  } catch (err) {
    return sendContactError(res, err);
  }
};

contactRouter.patch('/messages/:id/read', authenticateAdmin, markMessageReadHandler);
contactRouter.put('/messages/:id/read', authenticateAdmin, markMessageReadHandler);

// POST /api/contact/messages/clear OR DELETE /api/contact/messages — Clear all contact messages
const clearAllMessagesHandler = async (req, res) => {
  try {
    const deletedCount = await MessageModel.deleteMany({}, { strictAtlas: true });
    await recordAuditLog({
      req,
      action: 'DELETE',
      collectionName: 'messages',
      targetId: 'all',
      targetTitle: `Cleared ${deletedCount} contact inquiries`,
      before: null,
      after: null,
      metadata: { operation: 'CLEAR_ALL', deletedCount },
    });
    return res.json({
      success: true,
      deletedCount,
      message: 'All contact inquiries permanently cleared from MongoDB.',
    });
  } catch (err) {
    return sendContactError(res, err);
  }
};

contactRouter.post('/messages/clear', authenticateAdmin, clearAllMessagesHandler);
contactRouter.delete('/messages', authenticateAdmin, clearAllMessagesHandler);

// DELETE single inquiry from MongoDB (audit logs are preserved independently)
contactRouter.delete('/messages/:id', authenticateAdmin, async (req, res) => {
  const id = decodeURIComponent(req.params.id || '').trim();
  try {
    const existing = await MessageModel.findById(id);
    await MessageModel.findByIdAndDelete(id, { strictAtlas: true });
    if (existing?.id && String(existing.id) !== id) {
      await MessageModel.findByIdAndDelete(String(existing.id), { strictAtlas: true });
    }
    if (existing?._id && String(existing._id) !== id) {
      await MessageModel.findByIdAndDelete(String(existing._id), { strictAtlas: true });
    }
    await recordAuditLog({
      req,
      action: 'DELETE',
      collectionName: 'messages',
      targetId: existing?.id || existing?._id || id,
      targetTitle: existing
        ? `${existing.name || 'Inquiry'} — ${existing.subject || 'Portfolio Contact Inquiry'}`
        : id,
      before: existing,
      after: null,
    });
    return res.json({
      success: true,
      id,
      message: 'Inquiry permanently removed from MongoDB database.',
    });
  } catch (err) {
    return sendContactError(res, err);
  }
});

