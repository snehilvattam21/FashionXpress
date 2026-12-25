// API base resolution for The Fashion Xpress frontend.
//
// Preview safety first: a Vercel *preview* deployment must always talk to
// the dark-tfx-integration branch API alias. VITE_API_URL is set for both
// Production and Preview in Vercel, so a stale value (e.g. the old Render
// service) baked into a preview build would otherwise override the fallback
// and break login OTP. Therefore on preview hostnames the env var is
// ignored entirely.
// Production hostnames may use VITE_API_URL, unless it points at the old
// Render service, which lacks the current OTP/trial backend and env vars.
const PREVIEW_API_BASE =
  'https://fashion-xpress-api-server-git-2f1694-prateek2007-cmds-projects.vercel.app';
const PRODUCTION_API_BASE = 'https://fashion-xpress-api-server.vercel.app';
const PRODUCTION_HOSTS = new Set([
  'thefashionxpress.com',
  'www.thefashionxpress.com',
  'fashion-xpress-fashion-xpress.vercel.app',
]);

function normalizeApiBase(raw: string): string {
  return raw.trim().replace(/\/+$/, '').replace(/\/api$/, '');
}

export function getApiBaseUrl(): string {
  const host =
    typeof window !== 'undefined' ? window.location.hostname : '';
  if (host === 'localhost' || host === '127.0.0.1') return '';
  // Any *.vercel.app host that is not the exact production alias is a
  // preview/branch deployment -> branch API, ignoring VITE_API_URL.
  if (host.endsWith('.vercel.app') && !PRODUCTION_HOSTS.has(host)) {
    return PREVIEW_API_BASE;
  }
  const fromEnv = import.meta.env.VITE_API_URL as string | undefined;
  if (fromEnv && fromEnv.trim() && !fromEnv.includes('onrender.com')) {
    return normalizeApiBase(fromEnv);
  }
  if (host) return PRODUCTION_API_BASE;
  return '';
}
