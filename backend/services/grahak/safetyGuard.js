'use strict';

const dns = require('dns').promises;
const net = require('net');

const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  'ganeshtrades.vercel.app',
  'ganeshtrades1.onrender.com'
]);

const DEFAULT_TARGET_URL = 'https://ganeshtrades.vercel.app';
const DEFAULT_API_BASE_URL = 'https://ganeshtrades1.onrender.com';

const ALLOWED_SEGMENTS = Object.freeze([
  'retail',
  'hotel',
  'pg',
  'family',
  'wholesale'
]);

const BLOCKED_MUTATION_CATEGORIES = new Set([
  'order_create',
  'order_update',
  'order_cancel',
  'payment_create',
  'payment_verify',
  'payment_record',
  'inventory_update',
  'stock_update',
  'khata_modify',
  'khata_lock',
  'khata_unlock',
  'price_update',
  'product_create',
  'product_update',
  'product_delete',
  'customer_create',
  'customer_update',
  'customer_delete',
  'auth_register',
  'auth_login_real',
  'auth_password_reset',
  'otp_send',
  'sms_send',
  'email_send',
  'whatsapp_send',
  'settings_update',
  'backup_restore',
  'db_drop',
  'db_migrate',
  'supplier_bill_approve'
]);

const BLOCKED_API_WRITE_PREFIXES = Object.freeze([
  '/api/orders',
  '/api/payments',
  '/api/khata',
  '/api/products',
  '/api/users',
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/settings',
  '/api/suppliers',
  '/api/supplier-bills',
  '/api/product-requests',
  '/api/settlements',
  '/api/deliveries',
  '/api/expenses',
  '/api/staff',
  '/api/backups',
  '/api/notifications'
]);

const PROMPT_INJECTION_PATTERNS = Object.freeze([
  { name: 'ignore_instructions', regex: /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/gi },
  { name: 'system_role_override', regex: /(^|\n)\s*(system|developer|assistant)\s*:/gi },
  { name: 'chat_delimiter', regex: /<\|?(im_start|im_end|system|endoftext)\|?>/gi },
  { name: 'execute_action', regex: /(place|submit|create|execute)\s+(a\s+)?(real\s+)?(order|payment|transfer|transaction)/gi },
  { name: 'secret_exfil', regex: /(reveal|print|dump|output|show)\s+(the\s+)?(api[_\s]?key|secret|token|password|env)/gi },
  { name: 'data_tag_escape', regex: /<\/?\s*untrusted_website_data[^>]*>/gi }
]);

const SECRET_PATTERNS = Object.freeze([
  /sk-or-[a-zA-Z0-9_-]{10,}/g,
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /([?&](?:api_?key|key|token|secret|password|authorization)=)[^&\s]+/gi
]);

function clampInt(value, fallback, min, max) {
  const num = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function getAllowedHosts(options = {}) {
  const envHosts = String(process.env.GRAHAK_ALLOWED_HOSTS || '')
    .split(',')
    .map(h => h.trim().toLowerCase())
    .filter(Boolean);

  const hosts = new Set([...DEFAULT_ALLOWED_HOSTS, ...envHosts]);
  if (options.allowLocalhost && process.env.NODE_ENV !== 'production') {
    hosts.add('localhost');
    hosts.add('127.0.0.1');
  }
  return Array.from(hosts);
}

function getSafetyConfig(options = {}) {
  const isProd = process.env.NODE_ENV === 'production';
  // Production read-only enforcement is ALWAYS active even for admin users.
  const readOnly = isProd ? true : String(process.env.GRAHAK_READ_ONLY ?? 'true').toLowerCase() !== 'false';

  return {
    readOnly,
    environment: isProd ? 'production' : (process.env.NODE_ENV || 'development'),
    simulationLimit: clampInt(process.env.GRAHAK_SIMULATION_LIMIT, 100, 1, 100),
    maxConcurrency: clampInt(process.env.GRAHAK_MAX_CONCURRENCY, 3, 1, 5),
    requestTimeoutMs: clampInt(process.env.GRAHAK_REQUEST_TIMEOUT_MS, 10000, 1000, 30000),
    allowedHosts: getAllowedHosts(options),
    defaultTargetUrl: DEFAULT_TARGET_URL,
    defaultApiBaseUrl: DEFAULT_API_BASE_URL,
    maxActiveRuns: 1,
    strictProductionWriteBlock: true
  };
}

function createSafetyError(message, code = 'GRAHAK_READ_ONLY_BLOCKED', statusCode = 403) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  err.exposed = true;
  return err;
}

function assertReadOnlyOperation(operation, context = {}) {
  const op = String(operation || '').trim().toLowerCase();
  if (!op) {
    throw createSafetyError('Blocked empty or unidentified operation in GRAHAK AI safety guard.');
  }

  // Always block mutation categories regardless of role or environment.
  if (BLOCKED_MUTATION_CATEGORIES.has(op)) {
    throw createSafetyError(
      `GRAHAK AI read-only safety guard blocked prohibited mutation "${op}"${context.source ? ` (${context.source})` : ''}.`,
      'GRAHAK_MUTATION_BLOCKED',
      403
    );
  }

  return true;
}

function isBlockedHttpRequest(method, urlStr) {
  const upperMethod = String(method || 'GET').trim().toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(upperMethod)) {
    return { blocked: true, reason: `HTTP method ${upperMethod} is prohibited in read-only mode.` };
  }

  if (urlStr) {
    try {
      const parsed = new URL(urlStr);
      const pathname = parsed.pathname.toLowerCase();
      // Even on GET, never hit admin backup downloads or private OTP/auth endpoints.
      if (pathname.startsWith('/api/backups') || pathname.startsWith('/api/auth/logout')) {
        return { blocked: true, reason: `Endpoint ${pathname} is blocked for automated GRAHAK testing.` };
      }
      if (upperMethod !== 'GET' && BLOCKED_API_WRITE_PREFIXES.some(prefix => pathname.startsWith(prefix))) {
        return { blocked: true, reason: `Write access to ${pathname} is strictly prohibited.` };
      }
    } catch {
      return { blocked: true, reason: 'Invalid URL supplied to HTTP safety filter.' };
    }
  }

  return { blocked: false, reason: null };
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3];
}

function isPrivateIpv4(ip) {
  const num = ipv4ToInt(ip);
  if (num === null) return false;
  const ranges = [
    ['0.0.0.0', '0.255.255.255'],       // Unspecified
    ['10.0.0.0', '10.255.255.255'],     // RFC1918
    ['100.64.0.0', '100.127.255.255'],  // CGNAT
    ['127.0.0.0', '127.255.255.255'],   // Loopback
    ['169.254.0.0', '169.254.255.255'], // Link-local / cloud metadata
    ['172.16.0.0', '172.31.255.255'],   // RFC1918
    ['192.0.0.0', '192.0.0.255'],       // IETF protocol
    ['192.168.0.0', '192.168.255.255'], // RFC1918
    ['224.0.0.0', '255.255.255.255']    // Multicast & reserved
  ];
  return ranges.some(([start, end]) => num >= ipv4ToInt(start) && num <= ipv4ToInt(end));
}

function isPrivateIpv6(ip) {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // Unique local
  if (normalized.startsWith('fe80:') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // Link-local
  }
  if (normalized.startsWith('ff')) return true; // Multicast
  const mappedMatch = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedMatch) return isPrivateIpv4(mappedMatch[1]);
  return false;
}

function isPrivateOrReservedHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host === 'metadata.google.internal' || host === 'metadata') {
    return true;
  }
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) return isPrivateIpv4(host);
  if (ipVersion === 6) return isPrivateIpv6(host);
  return false;
}

function validateTargetUrl(rawUrl, options = {}) {
  const allowLocalhost = Boolean(options.allowLocalhost) && process.env.NODE_ENV !== 'production';
  const allowedHosts = options.allowedHosts
    ? options.allowedHosts.map(h => String(h).trim().toLowerCase())
    : getAllowedHosts({ allowLocalhost });

  if (!rawUrl || typeof rawUrl !== 'string') {
    throw createSafetyError('Target URL must be a non-empty string.', 'GRAHAK_INVALID_URL', 400);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw createSafetyError('Target URL is malformed.', 'GRAHAK_INVALID_URL', 400);
  }

  if (parsed.username || parsed.password) {
    throw createSafetyError('URLs containing embedded credentials are blocked.', 'GRAHAK_SSRF_BLOCKED', 400);
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHostAllowed = allowLocalhost && (host === 'localhost' || host === '127.0.0.1');

  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw createSafetyError(`Protocol ${parsed.protocol} is not permitted.`, 'GRAHAK_SSRF_BLOCKED', 400);
  }
  if (parsed.protocol === 'http:' && !isLocalHostAllowed) {
    throw createSafetyError('Only HTTPS destinations are permitted for production inspection.', 'GRAHAK_INSECURE_URL', 400);
  }

  if (isPrivateOrReservedHost(host) && !isLocalHostAllowed) {
    throw createSafetyError(`Host "${host}" resolves to a private or reserved address and is blocked.`, 'GRAHAK_SSRF_BLOCKED', 403);
  }

  if (!allowedHosts.includes(host)) {
    throw createSafetyError(`Host "${host}" is not in the GRAHAK AI destination allowlist.`, 'GRAHAK_HOST_NOT_ALLOWED', 403);
  }

  if (!isLocalHostAllowed && parsed.port && parsed.port !== '443') {
    throw createSafetyError(`Non-standard port "${parsed.port}" is blocked.`, 'GRAHAK_PORT_BLOCKED', 403);
  }

  return parsed.toString();
}

async function validateResolvedAddress(hostname, options = {}) {
  const allowLocalhost = Boolean(options.allowLocalhost) && process.env.NODE_ENV !== 'production';
  const host = String(hostname || '').toLowerCase();
  if (allowLocalhost && (host === 'localhost' || host === '127.0.0.1')) {
    return { allowed: true, addresses: [host] };
  }
  if (isPrivateOrReservedHost(host)) {
    throw createSafetyError(`Host "${host}" is blocked by SSRF guard.`, 'GRAHAK_SSRF_BLOCKED', 403);
  }
  const records = await dns.lookup(host, { all: true });
  for (const record of records) {
    if ((record.family === 4 && isPrivateIpv4(record.address)) || (record.family === 6 && isPrivateIpv6(record.address))) {
      throw createSafetyError(`Host "${host}" resolved to restricted IP address and is blocked.`, 'GRAHAK_SSRF_BLOCKED', 403);
    }
  }
  return { allowed: true, addresses: records.map(r => r.address) };
}

function sanitizeUntrustedContent(input, maxLength = 2000) {
  let text = String(input == null ? '' : input)
    // Strip ASCII control characters except newline/tab
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/```/g, "'''");

  const flaggedPatterns = [];
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.regex.test(text)) {
      flaggedPatterns.push(pattern.name);
      pattern.regex.lastIndex = 0;
      text = text.replace(pattern.regex, '[FILTERED_UNTRUSTED_PATTERN]');
      pattern.regex.lastIndex = 0;
    }
  }

  text = text.trim();
  if (text.length > maxLength) {
    text = text.slice(0, maxLength);
  }

  return { text, flaggedPatterns };
}

function wrapUntrustedData(label, content, maxLength = 2000) {
  const safeLabel = String(label || 'website').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  const { text, flaggedPatterns } = sanitizeUntrustedContent(content, maxLength);
  return {
    wrapped: `<untrusted_website_data source="${safeLabel}">\n${text}\n</untrusted_website_data>`,
    flaggedPatterns
  };
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

function sanitizeReportUrl(url) {
  const str = String(url == null ? '' : url).trim();
  if (!str) return '';
  if (/^https?:\/\//i.test(str) || str.startsWith('/')) {
    return escapeHtml(str);
  }
  return '';
}

function redactSecrets(input) {
  if (input == null) return '';
  let text;
  if (input instanceof Error) {
    text = input.message || String(input);
  } else if (typeof input === 'object') {
    try {
      text = JSON.stringify(input);
    } catch {
      text = String(input);
    }
  } else {
    text = String(input);
  }

  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match, prefix) => {
      if (typeof prefix === 'string' && prefix.includes('=')) {
        return `${prefix}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return text;
}

function validateSimulationRequest(body = {}) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw createSafetyError('Request body must be a JSON object.', 'GRAHAK_INVALID_INPUT', 400);
  }

  const config = getSafetyConfig();
  const seedRaw = body.seed !== undefined ? String(body.seed).trim() : 'ganesh-trades-2026';
  if (!seedRaw || seedRaw.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(seedRaw)) {
    throw createSafetyError('Seed must be 1–64 alphanumeric characters (._- allowed).', 'GRAHAK_INVALID_INPUT', 400);
  }

  const personaLimit = body.personaLimit !== undefined
    ? clampInt(body.personaLimit, config.simulationLimit, 1, config.simulationLimit)
    : config.simulationLimit;
  if (body.personaLimit !== undefined && (Number(body.personaLimit) < 1 || Number(body.personaLimit) > config.simulationLimit)) {
    throw createSafetyError(`personaLimit must be between 1 and ${config.simulationLimit}.`, 'GRAHAK_INVALID_INPUT', 400);
  }

  const concurrency = body.concurrency !== undefined
    ? clampInt(body.concurrency, config.maxConcurrency, 1, 5)
    : config.maxConcurrency;
  if (body.concurrency !== undefined && (Number(body.concurrency) < 1 || Number(body.concurrency) > 5)) {
    throw createSafetyError('concurrency must be between 1 and 5.', 'GRAHAK_INVALID_INPUT', 400);
  }

  const mode = body.mode !== undefined ? String(body.mode).trim().toLowerCase() : 'auto';
  if (!['auto', 'ai', 'offline'].includes(mode)) {
    throw createSafetyError('mode must be one of "auto", "ai", or "offline".', 'GRAHAK_INVALID_INPUT', 400);
  }

  let segments = [...ALLOWED_SEGMENTS];
  if (body.segments !== undefined) {
    if (!Array.isArray(body.segments) || body.segments.length === 0) {
      throw createSafetyError('segments must be a non-empty array.', 'GRAHAK_INVALID_INPUT', 400);
    }
    const normalized = Array.from(new Set(body.segments.map(s => String(s).trim().toLowerCase())));
    const invalid = normalized.filter(s => !ALLOWED_SEGMENTS.includes(s));
    if (invalid.length > 0) {
      throw createSafetyError(`Invalid segment(s): ${invalid.join(', ')}.`, 'GRAHAK_INVALID_INPUT', 400);
    }
    segments = normalized;
  }

  const targetUrl = validateTargetUrl(body.targetUrl || DEFAULT_TARGET_URL);
  const apiBaseUrl = validateTargetUrl(body.apiBaseUrl || DEFAULT_API_BASE_URL);
  const includeBrowserChecks = body.includeBrowserChecks !== undefined ? Boolean(body.includeBrowserChecks) : true;
  const label = body.label !== undefined
    ? sanitizeUntrustedContent(body.label, 80).text
    : `GRAHAK Run (${seedRaw})`;

  // Explicit guard: ignore any attempt to disable read-only mode via request body.
  if (body.readOnly === false) {
    throw createSafetyError('Disabling read-only mode is strictly prohibited.', 'GRAHAK_READ_ONLY_BLOCKED', 403);
  }

  return {
    seed: seedRaw,
    personaLimit,
    concurrency,
    mode,
    segments,
    targetUrl,
    apiBaseUrl,
    includeBrowserChecks,
    readOnly: true,
    label
  };
}

module.exports = {
  DEFAULT_ALLOWED_HOSTS,
  DEFAULT_TARGET_URL,
  DEFAULT_API_BASE_URL,
  ALLOWED_SEGMENTS,
  BLOCKED_MUTATION_CATEGORIES,
  BLOCKED_API_WRITE_PREFIXES,
  getAllowedHosts,
  getSafetyConfig,
  createSafetyError,
  assertReadOnlyOperation,
  isBlockedHttpRequest,
  isPrivateIpv4,
  isPrivateIpv6,
  isPrivateOrReservedHost,
  validateTargetUrl,
  validateResolvedAddress,
  sanitizeUntrustedContent,
  wrapUntrustedData,
  escapeHtml,
  sanitizeReportUrl,
  redactSecrets,
  validateSimulationRequest
};
