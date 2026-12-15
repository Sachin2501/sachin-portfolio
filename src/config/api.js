// Centralized API configuration
// Uses VITE_API_BASE_URL when configured for split Vercel deployments (ignoring legacy onrender.com URLs),
// otherwise resolves /api/* requests against the same-origin Express / Vercel Serverless backend.

const rawEnvBase = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
export const API_BASE_URL = /^https?:\/\/[^/]*onrender\.com$/i.test(rawEnvBase) ? '' : rawEnvBase;

export const buildApiUrl = (endpoint) => {
  if (!endpoint) return API_BASE_URL ? `${API_BASE_URL}/api` : '/api';
  const raw = String(endpoint).trim();
  const stripped = raw.replace(/^https?:\/\/[^/]*onrender\.com/i, '');
  if (stripped.startsWith('http://') || stripped.startsWith('https://')) {
    return stripped;
  }
  const normalizedPath = stripped.startsWith('/') ? stripped : `/${stripped}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
};

export const apiFetch = (endpoint, options = {}) => {
  const url = buildApiUrl(endpoint);
  return fetch(url, options);
};
