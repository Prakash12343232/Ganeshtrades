const mongoose = require('mongoose');
const logger = require('./logger');

const WINDOW_MS = Math.max(10_000, Number(process.env.LATENCY_WINDOW_MS) || 5 * 60 * 1000);
const MAX_SAMPLES = Math.max(100, Number(process.env.LATENCY_MAX_SAMPLES) || 2000);
const DEFAULT_P95_THRESHOLD_MS = Math.max(50, Number(process.env.LATENCY_P95_THRESHOLD_MS) || 1000);
const DEFAULT_MIN_SAMPLES = Math.max(1, Number(process.env.LATENCY_MIN_SAMPLES) || 20);
const DEFAULT_COOLDOWN_MS = Math.max(1000, Number(process.env.LATENCY_ALERT_COOLDOWN_MS) || 5 * 60 * 1000);

const samples = [];
const recentAlerts = [];
let lastAlertAt = 0;

const IGNORED_PATH_PREFIXES = ['/api/health/live', '/api/health/ready', '/api/health', '/api/metrics'];

function getConfig() {
  return {
    windowMs: WINDOW_MS,
    thresholdMs: Math.max(50, Number(process.env.LATENCY_P95_THRESHOLD_MS) || DEFAULT_P95_THRESHOLD_MS),
    minSamples: Math.max(1, Number(process.env.LATENCY_MIN_SAMPLES) || DEFAULT_MIN_SAMPLES),
    cooldownMs: Math.max(1000, Number(process.env.LATENCY_ALERT_COOLDOWN_MS) || DEFAULT_COOLDOWN_MS)
  };
}

function pruneSamples(now = Date.now()) {
  const cutoff = now - WINDOW_MS;
  while (samples.length > 0 && (samples[0].ts < cutoff || samples.length > MAX_SAMPLES)) {
    samples.shift();
  }
}

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return Math.round(sortedAsc[idx] * 100) / 100;
}

function normalizeRouteKey(method, rawPath) {
  const pathOnly = String(rawPath || '/').split('?')[0];
  const segments = pathOnly.split('/').filter(Boolean).slice(0, 3);
  return `${method} /${segments.join('/')}`;
}

async function emitSlowLatencyAlert(stats, cfg) {
  const alertRecord = {
    triggeredAt: new Date().toISOString(),
    p95Ms: stats.p95Ms,
    p99Ms: stats.p99Ms,
    p50Ms: stats.p50Ms,
    sampleCount: stats.count,
    thresholdMs: cfg.thresholdMs,
    topSlowRoutes: stats.byRoute.slice(0, 3)
  };

  recentAlerts.unshift(alertRecord);
  if (recentAlerts.length > 25) recentAlerts.pop();

  logger.warn('Slow API p95 latency threshold exceeded', alertRecord);

  // Persist admin alert notification in MongoDB if connected (skip in test unless explicitly enabled)
  if (
    mongoose.connection?.readyState === 1 &&
    (process.env.NODE_ENV !== 'test' || process.env.ENABLE_LATENCY_DB_ALERTS === 'true')
  ) {
    try {
      const Notification = require('../models/Notification');
      await Notification.create({
        title: '🐢 Slow API Alert (High p95 Latency)',
        message: `API p95 latency reached ${stats.p95Ms}ms (threshold: ${cfg.thresholdMs}ms) across ${stats.count} requests.`,
        type: 'system',
        priority: 'high',
        recipientRole: 'admin',
        metadata: {
          alertKind: 'p95_latency',
          p95Ms: stats.p95Ms,
          p99Ms: stats.p99Ms,
          thresholdMs: cfg.thresholdMs,
          sampleCount: stats.count
        }
      });
    } catch (err) {
      logger.error('Failed to persist latency alert notification', { error: err });
    }
  }

  const webhookUrl = (process.env.ALERT_WEBHOOK_URL || '').trim();
  if (webhookUrl && typeof fetch === 'function') {
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'api_p95_latency_alert',
          service: 'ganesh-trades-api',
          ...alertRecord
        }),
        signal: AbortSignal.timeout(5000)
      });
    } catch (err) {
      logger.error('Failed to send latency alert webhook', { error: err });
    }
  }

  return alertRecord;
}

function recordLatencySample({ method = 'GET', path = '/', statusCode = 200, durationMs = 0, now = Date.now() }) {
  const pathOnly = String(path || '/').split('?')[0];
  if (!pathOnly.startsWith('/api')) return null;
  if (IGNORED_PATH_PREFIXES.some((prefix) => pathOnly.startsWith(prefix))) return null;

  const duration = Math.max(0, Number(durationMs) || 0);
  samples.push({
    ts: now,
    routeKey: normalizeRouteKey(method, pathOnly),
    statusCode: Number(statusCode) || 200,
    durationMs: duration
  });
  pruneSamples(now);

  const cfg = getConfig();
  const stats = getLatencyStats(now);
  if (
    stats.count >= cfg.minSamples &&
    stats.p95Ms > cfg.thresholdMs &&
    now - lastAlertAt >= cfg.cooldownMs
  ) {
    lastAlertAt = now;
    // Fire asynchronously so HTTP response completion is never delayed
    emitSlowLatencyAlert(stats, cfg).catch(() => {});
  }

  return stats;
}

function getLatencyStats(now = Date.now()) {
  pruneSamples(now);
  const cfg = getConfig();

  if (samples.length === 0) {
    return {
      windowMs: cfg.windowMs,
      thresholdMs: cfg.thresholdMs,
      minSamples: cfg.minSamples,
      count: 0,
      errorCount: 0,
      errorRate: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      avgMs: 0,
      maxMs: 0,
      alertActive: false,
      lastAlertAt: lastAlertAt ? new Date(lastAlertAt).toISOString() : null,
      recentAlerts: [...recentAlerts],
      byRoute: []
    };
  }

  const durations = samples.map((s) => s.durationMs).sort((a, b) => a - b);
  const sum = durations.reduce((acc, v) => acc + v, 0);
  const errorCount = samples.filter((s) => s.statusCode >= 500).length;

  const routeMap = new Map();
  for (const s of samples) {
    if (!routeMap.has(s.routeKey)) routeMap.set(s.routeKey, []);
    routeMap.get(s.routeKey).push(s.durationMs);
  }

  const byRoute = Array.from(routeMap.entries())
    .map(([route, vals]) => {
      const sorted = [...vals].sort((a, b) => a - b);
      return {
        route,
        count: vals.length,
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        maxMs: Math.round(sorted[sorted.length - 1] * 100) / 100
      };
    })
    .sort((a, b) => b.p95Ms - a.p95Ms)
    .slice(0, 15);

  const p95Ms = percentile(durations, 95);

  return {
    windowMs: cfg.windowMs,
    thresholdMs: cfg.thresholdMs,
    minSamples: cfg.minSamples,
    count: samples.length,
    errorCount,
    errorRate: Math.round((errorCount / samples.length) * 10000) / 100,
    p50Ms: percentile(durations, 50),
    p95Ms,
    p99Ms: percentile(durations, 99),
    avgMs: Math.round((sum / durations.length) * 100) / 100,
    maxMs: Math.round(durations[durations.length - 1] * 100) / 100,
    alertActive: samples.length >= cfg.minSamples && p95Ms > cfg.thresholdMs,
    lastAlertAt: lastAlertAt ? new Date(lastAlertAt).toISOString() : null,
    recentAlerts: [...recentAlerts],
    byRoute
  };
}

function resetLatencyMonitor() {
  samples.length = 0;
  recentAlerts.length = 0;
  lastAlertAt = 0;
}

module.exports = {
  recordLatencySample,
  getLatencyStats,
  resetLatencyMonitor,
  emitSlowLatencyAlert
};
