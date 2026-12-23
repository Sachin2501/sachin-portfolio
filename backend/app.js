import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { contactRouter } from './routes/contact.js';
import { portfolioRouter } from './routes/portfolio.js';
import { statsRouter } from './routes/stats.js';
import { authRouter } from './routes/auth.js';
import { auditLogsRouter } from './routes/auditLogs.js';
import { githubRouter } from './routes/github.js';
import {
  globalApiLimiter,
  contactRateLimiter,
  authRateLimiter,
  analyticsRateLimiter,
} from './middleware/rateLimiter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const certificatesDir = path.resolve(__dirname, '../public/certificates');

export const app = express();

// Trust reverse proxy if running behind Render, Railway, Vercel, or Nginx
app.set('trust proxy', 1);

// Middlewares - Support large uploads locally; enforce Vercel ~4.5 MB JSON guard on serverless
const IS_VERCEL = Boolean(process.env.VERCEL);
const VERCEL_JSON_LIMIT_BYTES = 4 * 1024 * 1024; // ~4 MB ceiling below Vercel's 4.5 MB hard limit
const VERCEL_SINGLE_BASE64_LIMIT_BYTES = 3 * 1024 * 1024; // 3 MB single base64 data URL ceiling
const VERCEL_TOTAL_BASE64_LIMIT_BYTES = 3.5 * 1024 * 1024; // 3.5 MB combined base64 ceiling

function measureBase64Payload(value, state = { maxField: 0, total: 0 }, depth = 0) {
  if (!value || depth > 6) return state;
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.includes(';base64,')) {
      const len = value.length;
      if (len > state.maxField) state.maxField = len;
      state.total += len;
    }
    return state;
  }
  if (Array.isArray(value)) {
    for (const item of value) measureBase64Payload(item, state, depth + 1);
  } else if (typeof value === 'object') {
    for (const v of Object.values(value)) measureBase64Payload(v, state, depth + 1);
  }
  return state;
}

app.use(cors());

// Pre-parser guard on Vercel for oversized JSON payloads (multipart/form-data is untouched for multer -> Cloudinary)
if (IS_VERCEL) {
  app.use((req, res, next) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const contentLength = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(contentLength) && contentLength > VERCEL_JSON_LIMIT_BYTES) {
        return res.status(413).json({
          success: false,
          code: 'BASE64_PAYLOAD_TOO_LARGE',
          error:
            'JSON payload exceeds Vercel serverless body limit (~4.5 MB). Please upload large images or PDFs as a multipart/form-data file instead of base64 JSON.',
        });
      }
    }
    return next();
  });
}

app.use(express.json({ limit: IS_VERCEL ? '4mb' : '25mb' }));
app.use(express.urlencoded({ extended: true, limit: IS_VERCEL ? '4mb' : '25mb' }));

// Post-parser guard on Vercel for large base64 data URLs inside JSON requests
if (IS_VERCEL) {
  app.use((req, res, next) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json') && req.body && typeof req.body === 'object') {
      const { maxField, total } = measureBase64Payload(req.body);
      if (maxField > VERCEL_SINGLE_BASE64_LIMIT_BYTES || total > VERCEL_TOTAL_BASE64_LIMIT_BYTES) {
        return res.status(413).json({
          success: false,
          code: 'BASE64_PAYLOAD_TOO_LARGE',
          error:
            'Base64 file payload is too large for Vercel serverless functions (~4.5 MB limit). Please upload this file as a multipart/form-data file upload instead of base64 JSON.',
        });
      }
    }
    return next();
  });
}

// Support direct file downloads (?download=1) and alias fallback for certificates
app.use('/certificates', (req, res, next) => {
  const decodedPath = decodeURIComponent(req.path || '').replace(/^\/+/, '');
  if (decodedPath === 'cert_1794402839759_c8srr.pdf') {
    const primaryPath = path.join(certificatesDir, 'cert_1794402839759_c8srr.pdf');
    const fallbackPath = path.join(certificatesDir, 'tcs-ai-hackathon.pdf');
    try {
      if (!fs.existsSync(primaryPath) && fs.existsSync(fallbackPath)) {
        req.url = '/tcs-ai-hackathon.pdf';
      }
    } catch {
      // Read-only or unavailable filesystem on serverless
    }
  }
  if (req.query && (req.query.download === '1' || req.query.download === 'true')) {
    const customName = req.query.filename
      ? String(req.query.filename).replace(/[^a-zA-Z0-9._-]/g, '_')
      : path.basename(decodedPath || 'certificate.pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${customName}"`);
  }
  next();
});

// Fast static serving for certificate images and PDFs with browser caching
app.use(
  '/certificates',
  express.static(certificatesDir, {
    maxAge: '1d',
    etag: true,
    lastModified: true,
  })
);

// 1. Apply Global Rate Limiter to all /api routes to prevent abuse & protect MongoDB
app.use('/api', globalApiLimiter);

// 1B. CDN & Browser Cache-Control policy for GET/HEAD /api requests
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }

  const q = req.query || {};
  const hasBypassQuery = ['sync', 'fresh', 'refresh', 'revalidate'].some((key) => {
    if (!Object.prototype.hasOwnProperty.call(q, key)) return false;
    const val = String(q[key] ?? '').trim().toLowerCase();
    return val !== '0' && val !== 'false';
  });

  if (hasBypassQuery || req.headers.authorization) {
    res.setHeader('Cache-Control', 'private, no-store');
    return next();
  }

  const routePath = (req.path || '/').toLowerCase();
  if (routePath === '/github' || routePath.startsWith('/github/')) {
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600');
  } else if (
    /^\/(projects|certifications|education|experience|skills|profile|seo)(\/|$)/.test(routePath)
  ) {
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  } else {
    res.setHeader('Cache-Control', 'private, no-store');
  }

  return next();
});

// 2. Specific Route Rate Limiters for heightened protection
app.use(
  '/api/contact',
  (req, res, next) =>
    req.method === 'POST' && req.path === '/' ? contactRateLimiter(req, res, next) : next(),
  contactRouter
);
app.use('/api/auth', authRateLimiter, authRouter);
app.use('/api/analytics/track', analyticsRateLimiter);
app.use('/api/mongo/connect', authRateLimiter);

// 3. Mount portfolio, stats, github, and audit-logs routers
app.use('/api/github', githubRouter);
app.use('/api', portfolioRouter);
app.use('/api', statsRouter);
app.use('/api/audit-logs', auditLogsRouter);

// Base backend status
app.get('/api', (_req, res) => {
  res.json({
    message: 'Sachin Kumar Portfolio Node.js & MongoDB API Engine',
    language: 'JavaScript (Node.js)',
    database: 'MongoDB NoSQL',
    rateLimiting: {
      status: 'active',
      engine: 'express-rate-limit',
      policies: {
        global: '5000 requests per 15 minutes',
        contact: '10 messages per 1 hour (anti-spam)',
        auth: '25 attempts per 15 minutes (brute-force guard)',
        analytics: '300 pings per minute',
      },
    },
    version: '2.1.0',
    documentation: {
      health: 'GET /api/health',
      portfolio: 'GET /api/portfolio',
      stats: 'GET /api/stats',
      projects: 'GET, POST, PUT, DELETE /api/projects',
      certifications: 'GET, POST, PUT, DELETE /api/certifications',
      education: 'GET, POST, PUT, DELETE /api/education',
      experience: 'GET, POST, PUT, DELETE /api/experience',
      skills: 'GET, POST, PUT, DELETE /api/skills',
      profile: 'GET, PUT /api/profile',
      contact: 'POST /api/contact, GET /api/contact/messages',
      auth: 'POST /api/auth/verify',
    },
  });
});

// JSON 404 handler for unmatched /api/* routes (Express 5 compatible)
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: `API route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Express error handler: return clean JSON for oversized payloads (413) or malformed JSON
app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
    return res.status(413).json({
      success: false,
      code: 'PAYLOAD_TOO_LARGE',
      error: IS_VERCEL
        ? 'Request payload exceeds Vercel serverless body limit (~4.5 MB). Please upload large files as multipart/form-data instead of base64 JSON.'
        : 'Request payload is too large. Please upload large files as multipart/form-data instead of base64 JSON.',
    });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_JSON',
      error: 'Invalid JSON request body.',
    });
  }
  return next(err);
});


