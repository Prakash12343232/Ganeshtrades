const { AsyncLocalStorage } = require('async_hooks');
const otel = require('@opentelemetry/api');

const logContextStorage = new AsyncLocalStorage();

const SECRET_KEY_PATTERN = /^(password|currentpassword|newpassword|confirmpassword|pass|pwd|secret|jwtsecret|apikey|api_key|x-api-key|authorization|auth|cookie|set-cookie|token|accesstoken|refreshtoken|idtoken|credential|otp|otpcode|otphash|pin|cvv|cardnumber|signature|gatewaysignature|salt|hashedtoken|privatekey|clientsecret)$/i;
const PHONE_KEY_PATTERN = /^(mobile|phone|phonenumber|whatsapp|whatsappnumber|contact|contactnumber)$/i;
const EMAIL_KEY_PATTERN = /^(email|useremail|adminemail|fromemail|toemail)$/i;
const PII_KEY_PATTERN = /^(address|street|area|pincode|postalcode|zip|zipcode|gstin|gstnumber|pan|aadhaar|ip|clientip|remoteaddress|x-forwarded-for|fullname|customername|suppliername|firstname|lastname|dob|dateofbirth)$/i;

function maskPhone(val) {
  const s = String(val ?? '');
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 6) {
    return `${digits.slice(0, 2)}${'*'.repeat(Math.max(2, digits.length - 4))}${digits.slice(-2)}`;
  }
  return '[REDACTED_PHONE]';
}

function maskEmail(val) {
  const s = String(val ?? '').trim();
  const at = s.indexOf('@');
  if (at > 1) {
    const local = s.slice(0, at);
    const domain = s.slice(at + 1);
    return `${local[0]}${'*'.repeat(Math.min(5, Math.max(2, local.length - 1)))}@${domain}`;
  }
  return '[REDACTED_EMAIL]';
}

function scrubTextPii(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  // Redact JWT tokens
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]');
  // Redact Bearer/Basic authorization values
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
  // Redact query secrets (?token=..., ?apiKey=..., ?password=...)
  out = out.replace(/([?&](?:token|access_token|refresh_token|apikey|api_key|key|secret|password|otp|signature)=)[^&\s]+/gi, '$1[REDACTED]');
  // Mask email addresses in prose
  out = out.replace(/\b([a-zA-Z0-9._%+-])([a-zA-Z0-9._%+-]*)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g, (_, first, rest, domain) => {
    const stars = '*'.repeat(Math.min(4, Math.max(2, rest.length)));
    return `${first}${stars}@${domain}`;
  });
  // Mask 10-digit Indian phone numbers (with optional +91 / 91 prefix)
  out = out.replace(/(?:\+?91[-.\s]?)?\b([6-9]\d)(\d{6})(\d{2})\b/g, '$1******$3');
  return out;
}

function sanitizeLogValue(value, keyName = '', seen = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return value;
  const normalizedKey = String(keyName || '').replace(/[\s_-]+/g, '').toLowerCase();

  if (normalizedKey) {
    if (SECRET_KEY_PATTERN.test(keyName) || SECRET_KEY_PATTERN.test(normalizedKey)) {
      return '[REDACTED]';
    }
    if (PHONE_KEY_PATTERN.test(keyName) || PHONE_KEY_PATTERN.test(normalizedKey)) {
      return maskPhone(value);
    }
    if (EMAIL_KEY_PATTERN.test(keyName) || EMAIL_KEY_PATTERN.test(normalizedKey)) {
      return maskEmail(value);
    }
    if (PII_KEY_PATTERN.test(keyName) || PII_KEY_PATTERN.test(normalizedKey)) {
      return '[REDACTED_PII]';
    }
  }

  if (typeof value === 'string') {
    return scrubTextPii(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) {
    return `[Buffer ${value.length} bytes]`;
  }
  if (value instanceof Error) {
    const errObj = {
      name: value.name,
      message: scrubTextPii(value.message || ''),
      ...(value.code ? { code: value.code } : {}),
      ...(value.status || value.statusCode ? { statusCode: value.status || value.statusCode } : {})
    };
    if (value.stack && process.env.NODE_ENV !== 'production') {
      errObj.stack = scrubTextPii(value.stack.split('\n').slice(0, 5).join('\n'));
    }
    return errObj;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    if (depth >= 5) return '[MaxDepth]';
    seen.add(value);

    // Mongoose ObjectId check
    if (value._bsontype === 'ObjectId' || (typeof value.toHexString === 'function' && value.id)) {
      return String(value);
    }

    if (Array.isArray(value)) {
      return value.slice(0, 25).map((item) => sanitizeLogValue(item, '', seen, depth + 1));
    }

    const out = {};
    for (const [k, v] of Object.entries(value)) {
      // Never serialize raw Express request/response objects or Axios config headers
      if (k === 'req' || k === 'res' || k === 'socket' || k === 'agent') continue;
      if (k === 'headers' && v && typeof v === 'object') {
        const safeHeaders = {};
        for (const [hk, hv] of Object.entries(v)) {
          safeHeaders[hk] = /^(authorization|cookie|set-cookie|x-api-key|x-otp-key)$/i.test(hk)
            ? '[REDACTED]'
            : sanitizeLogValue(hv, hk, seen, depth + 1);
        }
        out[k] = safeHeaders;
        continue;
      }
      out[k] = sanitizeLogValue(v, k, seen, depth + 1);
    }
    return out;
  }

  return scrubTextPii(String(value));
}

function runWithLogContext(ctx, fn) {
  const parent = logContextStorage.getStore() || {};
  return logContextStorage.run({ ...parent, ...ctx }, fn);
}

function getLogContext() {
  const store = logContextStorage.getStore() || {};
  const activeSpan = otel.trace.getSpan(otel.context.active());
  const spanCtx = activeSpan ? activeSpan.spanContext() : null;
  return {
    ...store,
    ...(spanCtx && otel.isSpanContextValid(spanCtx)
      ? { traceId: spanCtx.traceId, spanId: spanCtx.spanId }
      : {})
  };
}

let customSink = null;
function setLogSink(sinkFn) {
  customSink = typeof sinkFn === 'function' ? sinkFn : null;
}

function formatLogEntry(level, message, meta = {}) {
  const ctx = getLogContext();
  const safeMeta = meta && typeof meta === 'object' ? sanitizeLogValue(meta) : { detail: sanitizeLogValue(meta) };
  return {
    timestamp: new Date().toISOString(),
    level,
    service: process.env.SERVICE_NAME || 'ganesh-trades-api',
    env: process.env.NODE_ENV || 'development',
    ...ctx,
    message: scrubTextPii(String(message || '')),
    ...(safeMeta && typeof safeMeta === 'object' && Object.keys(safeMeta).length > 0 ? safeMeta : {})
  };
}

function writeLog(level, message, meta = {}) {
  const entry = formatLogEntry(level, message, meta);
  if (customSink) {
    try {
      customSink(entry);
    } catch {
      // ignore sink error
    }
  }

  if (process.env.NODE_ENV === 'test' && process.env.LOG_IN_TESTS !== 'true') {
    return entry;
  }

  const line = JSON.stringify(entry);
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else if (level === 'warn') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
  return entry;
}

const logger = {
  info: (message, meta) => writeLog('info', message, meta),
  warn: (message, meta) => writeLog('warn', message, meta),
  error: (message, meta) => writeLog('error', message, meta),
  debug: (message, meta) => {
    if (process.env.LOG_LEVEL === 'debug' || process.env.NODE_ENV === 'development') {
      return writeLog('debug', message, meta);
    }
    return null;
  },
  sanitize: sanitizeLogValue,
  scrubText: scrubTextPii,
  maskPhone,
  maskEmail,
  runWithLogContext,
  getLogContext,
  setLogSink
};

module.exports = logger;
