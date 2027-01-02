const logger = require('../utils/logger');

const DEFAULT_API_TIMEOUT_MS = Math.max(1000, Number(process.env.API_REQUEST_TIMEOUT_MS) || 25000);
const EXTENDED_API_TIMEOUT_MS = Math.max(DEFAULT_API_TIMEOUT_MS, Number(process.env.API_EXTENDED_TIMEOUT_MS) || 60000);

const EXTENDED_ROUTE_PREFIXES = [
  '/api/supplier-bills/scan',
  '/api/backups',
  '/api/import',
  '/api/grahak',
  '/api/ai'
];

function resolveTimeoutMs(req) {
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  if (EXTENDED_ROUTE_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return EXTENDED_API_TIMEOUT_MS;
  }
  return DEFAULT_API_TIMEOUT_MS;
}

/**
 * Enforces an upper-bound response timeout on incoming Express API requests so
 * stalled DB/upstream calls fail cleanly with 504 instead of exhausting worker sockets.
 */
function requestTimeoutMiddleware(customMs) {
  return (req, res, next) => {
    const timeoutMs = Number(customMs) > 0 ? Number(customMs) : resolveTimeoutMs(req);
    const controller = new AbortController();
    req.abortSignal = controller.signal;
    req.timedOut = false;

    const timer = setTimeout(() => {
      if (res.headersSent || res.writableEnded) return;
      req.timedOut = true;
      controller.abort(new Error(`API request timed out after ${timeoutMs}ms`));

      logger.warn('API request timed out', {
        method: req.method,
        path: String(req.originalUrl || req.url || '').split('?')[0],
        timeoutMs
      });

      res.status(504).json({
        success: false,
        code: 'REQUEST_TIMEOUT',
        message: 'Request timed out. Please try again.'
      });
    }, timeoutMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    const clear = () => clearTimeout(timer);
    res.on('finish', clear);
    res.on('close', clear);

    next();
  };
}

module.exports = {
  DEFAULT_API_TIMEOUT_MS,
  EXTENDED_API_TIMEOUT_MS,
  requestTimeoutMiddleware
};
