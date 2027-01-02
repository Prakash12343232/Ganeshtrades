const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { getLatencyStats } = require('../utils/latencyMonitor');

router.use(protect, authorize('admin', 'manager'));

// GET /api/metrics/latency — Live p50/p95/p99 API latency percentiles & alert status
router.get('/latency', (req, res) => {
  const stats = getLatencyStats();
  res.json({
    success: true,
    data: {
      ...stats,
      tracingEnabled: true,
      otlpConfigured: Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
    }
  });
});

module.exports = router;
