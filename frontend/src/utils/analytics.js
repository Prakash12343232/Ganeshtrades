export const CF_BEACON_URL = 'https://static.cloudflareinsights.com/beacon.min.js';

export function initCloudflareAnalytics(token = import.meta.env?.VITE_CF_WEB_ANALYTICS_TOKEN) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || typeof document === 'undefined') return false;

  if (document.querySelector('script[data-cf-beacon]')) {
    return true;
  }

  const script = document.createElement('script');
  script.defer = true;
  script.src = CF_BEACON_URL;
  script.setAttribute('data-cf-beacon', JSON.stringify({ token: cleanToken }));
  document.head.appendChild(script);
  return true;
}
