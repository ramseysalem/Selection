interface Config {
  API_URL: string;
  WS_URL: string;
}

/**
 * API origin. In local dev leave VITE_API_URL unset: requests go to relative /api/... and Vite proxies them
 * to the server. In production (e.g. Vercel → Render) set VITE_API_URL to the API origin,
 * e.g. https://outfit-matcher-api.onrender.com (with or without a trailing /api).
 */
export const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '').replace(/\/api$/, '');

/** Build an absolute API URL from an app path like '/api/wardrobe'. */
export function apiUrl(path: string): string {
  return `${API_ORIGIN}${path.startsWith('/') ? path : `/${path}`}`;
}

export const config: Config = {
  API_URL: `${API_ORIGIN}/api`,
  WS_URL: import.meta.env.VITE_WS_URL || 'ws://localhost:3000',
};
