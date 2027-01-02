const logger = require('../utils/logger');
const { tracingMiddleware } = require('../utils/tracing');
const { recordLatencySample } = require('../utils/latencyMonitor');

function requestObservabilityMiddleware(req, res, next) {
  return tracingMiddleware(req, res, () => {
    const startNs = process.hrtime.bigint();

    res.on('finish', () => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startNs) / 1e6) * 100) / 100;
      const pathOnly = String(req.originalUrl || req.url || '/').split('?')[0];

      recordLatencySample({
        method: req.method,
        path: pathOnly,
        statusCode: res.statusCode,
        durationMs
      });

      // Avoid noisy health-check access logs unless failing
      const isHealthProbe = pathOnly === '/api/health/live' || pathOnly === '/api/health/ready';
      if (!isHealthProbe || res.statusCode >= 400) {
        const logFn = res.statusCode >= 500 ? logger.error : res.statusCode >= 400 ? logger.warn : logger.info;
        logFn('HTTP request completed', {
          method: req.method,
          path: pathOnly,
          statusCode: res.statusCode,
          durationMs,
          userRole: req.user?.role || 'anonymous',
          userIdSuffix: req.user?._id ? String(req.user._id).slice(-6) : null
        });
      }
    });

    next();
  });
}

module.exports = {
  requestObservabilityMiddleware
};
