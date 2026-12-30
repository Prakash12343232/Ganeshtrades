const parseOrigin = (value) => {
  if (!value || typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
};

const normalizeOrigin = (value) => {
  const url = parseOrigin(value);
  return url ? url.origin : null;
};

const getAllowedOrigins = () => {
  const allowed = [
    'https://ganeshtrades.pages.dev',
    'https://ganeshtrades.vercel.app'
  ];

  const appendList = (raw, formatHostOnly = false) => {
    if (!raw) return;
    raw.split(',').forEach((entry) => {
      const trimmed = entry.trim().replace(/\/+$/, '');
      if (!trimmed) return;
      const candidate = formatHostOnly && !trimmed.startsWith('http')
        ? `https://${trimmed}`
        : trimmed;
      const normalized = normalizeOrigin(candidate) || candidate;
      if (normalized && !allowed.includes(normalized)) {
        allowed.push(normalized);
      }
    });
  };

  appendList(process.env.FRONTEND_URL);
  appendList(process.env.CF_PAGES_URL, true);
  appendList(process.env.RENDER_EXTERNAL_URL);
  appendList(process.env.VERCEL_URL, true);
  appendList(process.env.CORS_EXTRA_ORIGINS);

  if (process.env.NODE_ENV !== 'production') {
    [
      'http://localhost:5173',
      'http://localhost:4173',
      'http://localhost:5000',
      'http://127.0.0.1:5173',
      'http://127.0.0.1:4173',
      'http://127.0.0.1:5000',
      'http://localhost:3000'
    ].forEach((url) => {
      if (!allowed.includes(url)) allowed.push(url);
    });
  }

  return allowed;
};

const isOriginAllowed = (origin) => {
  const url = parseOrigin(origin);
  if (!url) return false;

  if (getAllowedOrigins().includes(url.origin)) {
    return true;
  }

  // Allow Cloudflare Pages branch preview URLs for ganeshtrades
  if (
    url.protocol === 'https:' &&
    (url.hostname === 'ganeshtrades.pages.dev' || url.hostname.endsWith('.ganeshtrades.pages.dev'))
  ) {
    return true;
  }

  if (process.env.NODE_ENV !== 'production') {
    if (
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname.endsWith('.run.app') ||
      url.hostname.endsWith('.google.com')
    ) {
      return true;
    }
  }

  return false;
};

const isSameServerOrigin = (origin, req) => {
  const url = parseOrigin(origin);
  const host = req.get('host');
  if (!url || !host) return false;
  return url.host.toLowerCase() === host.trim().toLowerCase();
};

const isTrustedCookieRequest = (req) => {
  const originHeader = req.get('origin');
  if (originHeader !== undefined) {
    return isOriginAllowed(originHeader) || isSameServerOrigin(originHeader, req);
  }

  const secFetchSite = String(req.get('sec-fetch-site') || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const refererHeader = req.get('referer');
  if (refererHeader !== undefined) {
    const refererOrigin = normalizeOrigin(refererHeader);
    if (!refererOrigin) return false;
    return isOriginAllowed(refererOrigin) || isSameServerOrigin(refererOrigin, req);
  }

  return true;
};

module.exports = {
  normalizeOrigin,
  getAllowedOrigins,
  isOriginAllowed,
  isSameServerOrigin,
  isTrustedCookieRequest
};
