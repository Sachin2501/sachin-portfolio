import { v2 as cloudinary } from 'cloudinary';
import path from 'path';

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const ALLOWED_PDF_MIME_TYPES = new Set([
  'application/pdf',
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_PDF_EXTENSIONS = new Set(['.pdf']);

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export const CLOUDINARY_CERTIFICATES_FOLDER = 'portfolio/certificates';
export const CLOUDINARY_RESUME_FOLDER = 'portfolio/resume';

/**
 * Configure and return whether Cloudinary credentials are set in environment.
 */
export function ensureCloudinaryConfigured() {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return false;
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  return true;
}

/**
 * Validate an uploaded multer file object on the server:
 * - Allowed types only: pdf, jpg, jpeg, png, webp
 * - Max size: 5 MB for images, 10 MB for PDFs
 */
export function validateUploadedFile(file) {
  if (!file || !file.buffer) {
    return { valid: false, error: 'No file provided for upload.' };
  }

  const originalName = String(file.originalname || 'file').trim();
  const ext = path.extname(originalName).toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase().trim();
  const size = Number(file.size ?? file.buffer.length ?? 0);

  const isPdfMime = ALLOWED_PDF_MIME_TYPES.has(mime);
  const isPdfExt = ALLOWED_PDF_EXTENSIONS.has(ext);
  const isImgMime = ALLOWED_IMAGE_MIME_TYPES.has(mime);
  const isImgExt = ALLOWED_IMAGE_EXTENSIONS.has(ext);

  // Must match either valid PDF or valid Image
  const isPdf = isPdfMime || (isPdfExt && (!mime || mime === 'application/octet-stream'));
  const isImage = isImgMime || (isImgExt && (!mime || mime === 'application/octet-stream'));

  // Reject if extension is explicitly disallowed or MIME is not in allowed sets
  if (ext && !ALLOWED_PDF_EXTENSIONS.has(ext) && !ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Invalid file type "${ext}". Allowed file types: PDF, JPG, JPEG, PNG, WEBP.`,
    };
  }

  if (!isPdf && !isImage) {
    return {
      valid: false,
      error: `Unsupported file type (${mime || ext || 'unknown'}). Allowed file types: PDF, JPG, JPEG, PNG, WEBP.`,
    };
  }

  if (isPdf && size > MAX_PDF_SIZE_BYTES) {
    const sizeMb = (size / (1024 * 1024)).toFixed(2);
    return {
      valid: false,
      error: `PDF file size (${sizeMb} MB) exceeds the maximum allowed limit of 10 MB.`,
    };
  }

  if (isImage && size > MAX_IMAGE_SIZE_BYTES) {
    const sizeMb = (size / (1024 * 1024)).toFixed(2);
    return {
      valid: false,
      error: `Image file size (${sizeMb} MB) exceeds the maximum allowed limit of 5 MB.`,
    };
  }

  return {
    valid: true,
    fileType: isPdf ? 'pdf' : 'image',
    originalName,
    mimetype: isPdf ? 'application/pdf' : mime,
    size,
  };
}

/**
 * Upload a file buffer to Cloudinary using upload_stream with resource_type: "auto".
 * Saves into the specified folder ("portfolio/certificates" or "portfolio/resume").
 */
export async function uploadBufferToCloudinary(file, folder = CLOUDINARY_CERTIFICATES_FOLDER) {
  const validation = validateUploadedFile(file);
  if (!validation.valid) {
    const err = new Error(validation.error);
    err.statusCode = 400;
    throw err;
  }

  if (!ensureCloudinaryConfigured()) {
    const err = new Error(
      'Cloudinary is not configured on the server. Please set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in your environment variables.'
    );
    err.statusCode = 500;
    throw err;
  }

  const baseName = path
    .basename(validation.originalName, path.extname(validation.originalName))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 60);

  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'auto',
        use_filename: true,
        unique_filename: true,
        filename_override: baseName || 'document',
      },
      (error, result) => {
        if (error || !result) {
          const uploadErr = new Error(
            error?.message || 'Failed to upload file to Cloudinary.'
          );
          uploadErr.statusCode = 502;
          return reject(uploadErr);
        }

        resolve({
          fileUrl: result.secure_url,
          publicId: result.public_id,
          resourceType: result.resource_type || (validation.fileType === 'pdf' ? 'image' : 'image'),
          fileType: validation.fileType,
          originalName: validation.originalName,
        });
      }
    );

    uploadStream.end(file.buffer);
  });
}

/**
 * Derive a lightweight first-page JPG preview URL (width 600) from a Cloudinary PDF upload.
 * Returns '' if the PDF was stored as "raw" (non-transformable) or not a Cloudinary URL.
 */
export function buildCloudinaryPdfPreviewUrl(uploadedAsset) {
  if (!uploadedAsset || uploadedAsset.fileType !== 'pdf') return '';
  if (String(uploadedAsset.resourceType || '').toLowerCase() !== 'image') return '';
  const rawUrl = String(uploadedAsset.fileUrl || '').trim();
  if (!rawUrl || !rawUrl.includes('res.cloudinary.com/')) return '';
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.includes('cloudinary.com')) return '';
    const match = parsed.pathname.match(/^(.*\/image\/upload\/)(.+)$/i);
    if (!match) return '';
    const prefix = match[1];
    const rest = match[2].replace(/\.pdf$/i, '.jpg');
    return `${parsed.origin}${prefix}pg_1,f_jpg,q_auto,w_600/${rest}`;
  } catch {
    return '';
  }
}

/**
 * Parse a legacy Cloudinary URL to derive publicId, resourceType, and fileType
 * when publicId was not explicitly stored in the database.
 */
export function parseCloudinaryUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.includes('res.cloudinary.com/')) return null;

  try {
    const parsedUrl = new URL(trimmed);
    if (!parsedUrl.hostname.includes('cloudinary.com')) return null;

    const pathname = decodeURIComponent(parsedUrl.pathname);
    // Match /<resource_type>/upload/...
    const match = pathname.match(/\/(image|raw|video)\/upload\/(.+)$/i);
    if (!match) return null;

    const resourceType = match[1].toLowerCase();
    let afterUpload = match[2];

    // Strip any transformation segments before the version segment (e.g. "c_scale,w_500/v1234567/...")
    const versionMatch = afterUpload.match(/(?:^|\/)v\d+\/(.+)$/);
    if (versionMatch) {
      afterUpload = versionMatch[1];
    } else {
      // If there is no v123456 segment, strip transformation segments containing commas or key_value
      const segments = afterUpload.split('/');
      while (segments.length > 1 && (segments[0].includes(',') || /^[a-z]{1,3}_/.test(segments[0]))) {
        segments.shift();
      }
      afterUpload = segments.join('/');
    }

    if (!afterUpload) return null;

    const lowerPath = afterUpload.toLowerCase();
    const isPdf = lowerPath.endsWith('.pdf');
    const fileType = isPdf ? 'pdf' : 'image';

    const publicIdWithoutExt = afterUpload.replace(/\.[a-zA-Z0-9]+$/, '');
    const publicId = resourceType === 'raw' ? afterUpload : publicIdWithoutExt;

    if (!publicId) return null;

    return {
      fileUrl: trimmed,
      publicId,
      publicIdWithoutExt,
      publicIdWithExt: afterUpload,
      resourceType,
      fileType,
    };
  } catch {
    return null;
  }
}

/**
 * Delete a file from Cloudinary using its publicId and resourceType.
 * Handles missing files ("not found") or unconfigured credentials gracefully
 * without throwing so database deletion is never blocked.
 */
export async function deleteFromCloudinary(publicId, resourceType = 'image') {
  if (!publicId || typeof publicId !== 'string') {
    return { deleted: false, reason: 'missing_public_id' };
  }

  if (!ensureCloudinaryConfigured()) {
    return { deleted: false, reason: 'cloudinary_not_configured' };
  }

  const normalizedType = ['image', 'raw', 'video'].includes(String(resourceType).toLowerCase())
    ? String(resourceType).toLowerCase()
    : 'image';

  try {
    const res = await cloudinary.uploader.destroy(publicId, {
      resource_type: normalizedType,
      invalidate: true,
    });

    if (res?.result === 'ok') {
      return { deleted: true, result: res.result, resourceType: normalizedType };
    }

    // If result is "not found", try alternate resource_type ('raw' <-> 'image') or with/without extension
    const altType = normalizedType === 'image' ? 'raw' : 'image';
    const altRes = await cloudinary.uploader.destroy(publicId, {
      resource_type: altType,
      invalidate: true,
    }).catch(() => null);

    if (altRes?.result === 'ok') {
      return { deleted: true, result: altRes.result, resourceType: altType };
    }

    // Also try without extension if publicId had an extension (e.g., .pdf)
    const strippedId = publicId.replace(/\.[a-zA-Z0-9]+$/, '');
    if (strippedId !== publicId) {
      const strippedRes = await cloudinary.uploader.destroy(strippedId, {
        resource_type: normalizedType,
        invalidate: true,
      }).catch(() => null);
      if (strippedRes?.result === 'ok') {
        return { deleted: true, result: strippedRes.result, resourceType: normalizedType };
      }
    }

    return {
      deleted: false,
      result: res?.result || 'not_found',
      resourceType: normalizedType,
    };
  } catch (err) {
    console.warn(`[Cloudinary Destroy Warning] publicId="${publicId}":`, err.message);
    return {
      deleted: false,
      reason: err.message || 'destroy_error',
      resourceType: normalizedType,
    };
  }
}
