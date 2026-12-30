const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const brotliCompression = require('./middleware/compression');
const mongoSanitize = require('express-mongo-sanitize');
const xss = require('xss-clean');
const hpp = require('hpp');
const path = require('path');
require('dotenv').config({ override: false });

const { initTracing, shutdownTracing } = require('./utils/tracing');
initTracing();

const logger = require('./utils/logger');

// Safe startup diagnostics (no secrets printed)
// Build trigger: 2026-10-11T14:50:00Z - fix: Render API-only routing and SPA fallback ENOENT guard
console.log(`🔧 NODE_ENV: ${process.env.NODE_ENV || 'not set'}`);
console.log(`🔧 MONGODB_URI: ${process.env.MONGODB_URI ? 'set (' + process.env.MONGODB_URI.length + ' chars)' : '❌ NOT SET'}`);
console.log(`🔧 JWT_SECRET: ${process.env.JWT_SECRET ? 'set (' + process.env.JWT_SECRET.length + ' chars)' : '❌ NOT SET'}`);
console.log(`🔧 FRONTEND_URL: ${process.env.FRONTEND_URL || '❌ NOT SET'}`);

const connectDB = require('./config/db');
const { initCronJobs } = require('./config/cron');
const errorHandler = require('./middleware/errorHandler');
const { requestObservabilityMiddleware } = require('./middleware/observability');
const { requestTimeoutMiddleware } = require('./middleware/timeout');

// Route imports
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const productRoutes = require('./routes/products');
const orderRoutes = require('./routes/orders');
const paymentRoutes = require('./routes/payments');
const reviewRoutes = require('./routes/reviews');
const notificationRoutes = require('./routes/notifications');
const dashboardRoutes = require('./routes/dashboard');
const reportRoutes = require('./routes/reports');
const auditRoutes = require('./routes/audit');
const supplierRoutes = require('./routes/suppliers');
const expenseRoutes = require('./routes/expenses');
const deliveryRoutes = require('./routes/deliveries');
const backupRoutes = require('./routes/backups');
const settingsRoutes = require('./routes/settings');
const mediaRoutes = require('./routes/media');
const importRoutes = require('./routes/import');
const aiRoutes = require('./routes/ai');
// Phase 1: workforce management
const staffRoutes = require('./routes/staff');
const workerRoutes = require('./routes/worker');
// Phase 2: Khata lock/unlock, customer product requests, AI supplier bill scanner
const khataRoutes = require('./routes/khata');
const productRequestRoutes = require('./routes/productRequests');
const supplierBillRoutes = require('./routes/supplierBills');
// GRAHAK AI: read-only 100-persona customer simulation module
const grahakRoutes = require('./routes/grahak');
const jobsRoutes = require('./routes/jobs');
const metricsRoutes = require('./routes/metrics');
const contactRoutes = require('./routes/contact');
const { createRateLimitStore } = require('./middleware/rateLimiters');
const { getCacheStats, closeCache } = require('./utils/cache');
const { getAllCircuitBreakerStates } = require('./utils/circuitBreaker');
const { INSTANCE_ID } = require('./utils/distributedLock');
const { getLatencyStats } = require('./utils/latencyMonitor');
const { startWorkerLoop, stopWorkerLoop, getQueueMetrics } = require('./services/jobQueue');

const app = express();
app.set('trust proxy', 1);

const fs = require('fs');

if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ FATAL: JWT_SECRET must be set in production. Refusing to start.');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'test') {
    process.env.JWT_SECRET = 'testsecret';
  } else {
    console.warn('⚠️ JWT_SECRET not set — using development-only default. Do not use in production.');
    process.env.JWT_SECRET = 'ganesh_trades_dev_jwt_secret_do_not_use_in_prod';
  }
}

// Connect to MongoDB. A production connection failure is fatal; serving demo
// data after an Atlas outage would be both misleading and unsafe.
connectDB().catch((error) => {
  console.error(`❌ Database startup failed: ${error.message}`);
  if (process.env.NODE_ENV === 'production') process.exit(1);
});

// Init Cron Jobs & Background Worker (disable via ENABLE_EMBEDDED_CRON=false / ENABLE_JOB_WORKER=false when running dedicated worker.js)
if (process.env.NODE_ENV !== 'test') {
  initCronJobs();
  if (process.env.ENABLE_JOB_WORKER !== 'false') {
    startWorkerLoop(Number(process.env.JOB_WORKER_POLL_MS) || 5000);
  }
}

// ──────────────────────────────────────────────────────────────────────
// CRITICAL: Serve frontend static assets BEFORE any other middleware.
// ──────────────────────────────────────────────────────────────────────
const frontendDist = path.join(__dirname, '../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist, {
    maxAge: '1y',
    immutable: true,
    index: false  // Don't serve index.html for '/' here; the SPA fallback handles it
  }));
}

const { getAllowedOrigins, isOriginAllowed } = require('./utils/origin');

// CORS — Build allowed origins list
const allowedOrigins = getAllowedOrigins();

console.log('🔒 CORS allowed origins:', allowedOrigins);

// CORS middleware - must run before security and rate-limiting middleware to handle preflights correctly
app.use(cors({
  origin(origin, callback) {
    // Allow requests with no origin (same-origin GET, server-to-server, curl, mobile apps)
    if (!origin) return callback(null, true);
    if (isOriginAllowed(origin)) return callback(null, true);
    console.warn(`⛔ CORS rejected origin: ${origin}`);
    return callback(null, false); // Reject cleanly without raising a 500 error in the backend
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Idempotency-Key', 'X-Turnstile-Token'],
  exposedHeaders: ['Idempotency-Key', 'X-Idempotency-Replayed'],
  optionsSuccessStatus: 204
}));

// Security middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: false
}));

// Rate limiting (API routes only — uses shared Redis store when REDIS_URL is configured)
if (process.env.NODE_ENV !== 'test') {
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 200, // 200 requests per 15 mins
    standardHeaders: true,
    legacyHeaders: false,
    store: createRateLimitStore('gt:rl:global:'),
    validate: { xForwardedForHeader: false, trustProxy: false },
    message: { success: false, message: 'Too many requests, please try again later.' }
  });
  app.use('/api/', limiter);
}

// Cashfree webhook MUST receive the untouched raw body before express.json() parses it
app.post(
  '/api/payments/cashfree/webhook',
  requestObservabilityMiddleware,
  requestTimeoutMiddleware(),
  express.raw({ type: 'application/json', limit: '1mb' }),
  paymentRoutes.cashfreeWebhookHandler
);

// Body parser
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Data sanitization against NoSQL query injection
app.use(mongoSanitize());

// Data sanitization against XSS
app.use(xss());

// Prevent parameter pollution
app.use(hpp());

// Compress responses (Brotli with gzip/deflate fallback)
app.use(brotliCompression());

// Structured observability (OpenTelemetry span, traceparent propagation, non-PII access log, p95 latency monitor)
app.use(requestObservabilityMiddleware);

// Enforce request timeout on all API endpoints
app.use('/api', requestTimeoutMiddleware());

// Static files (uploads)
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  dotfiles: 'deny',
  index: false,
  maxAge: '1d',
  setHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
  }
}));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/deliveries', deliveryRoutes);
app.use('/api/backups', backupRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/import', importRoutes);
app.use('/api/ai', aiRoutes);
// Phase 1: workforce management
app.use('/api/staff', staffRoutes);
app.use('/api/worker', workerRoutes);
// Phase 2: Khata lock/unlock, customer product requests, AI supplier bill scanner
app.use('/api/khata', khataRoutes);
app.use('/api/product-requests', productRequestRoutes);
app.use('/api/supplier-bills', supplierBillRoutes);
// GRAHAK AI: admin-only read-only customer simulation API
app.use('/api/grahak', grahakRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/metrics', metricsRoutes);
app.use('/api/contact', contactRoutes);

// Liveness probe — returns 200 whenever the Node process event loop is responsive
app.get('/api/health/live', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    success: true,
    status: 'alive',
    instanceId: INSTANCE_ID,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date()
  });
});

// Readiness probe — returns 503 if MongoDB is disconnected so load balancers stop routing traffic
app.get('/api/health/ready', async (req, res) => {
  const mongoose = require('mongoose');
  res.setHeader('Cache-Control', 'no-store');
  const dbState = mongoose.connection.readyState;
  const dbStatus = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  const isReady = dbState === 1;

  let queue = null;
  if (isReady) {
    queue = await getQueueMetrics().catch(() => null);
  }
  const lat = getLatencyStats();

  return res.status(isReady ? 200 : 503).json({
    success: isReady,
    status: isReady ? 'ready' : 'not_ready',
    instanceId: INSTANCE_ID,
    database: dbStatus[dbState] || 'unknown',
    dbType: connectDB.getDbKind() || 'unknown',
    cache: getCacheStats(),
    queue,
    circuitBreakers: getAllCircuitBreakerStates(),
    latency: {
      p50Ms: lat.p50Ms,
      p95Ms: lat.p95Ms,
      p99Ms: lat.p99Ms,
      count: lat.count,
      thresholdMs: lat.thresholdMs,
      alertActive: lat.alertActive
    },
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date()
  });
});

// Health check
app.get('/api/health', async (req, res) => {
  const mongoose = require('mongoose');
  res.setHeader('Cache-Control', 'no-store');
  const dbState = mongoose.connection.readyState;
  const dbStatus = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  const queue = dbState === 1 ? await getQueueMetrics().catch(() => null) : null;
  const lat = getLatencyStats();
  res.json({
    success: true,
    message: 'Ganesh Trades API is running',
    environment: process.env.NODE_ENV || 'not set',
    instanceId: INSTANCE_ID,
    database: dbStatus[dbState] || 'unknown',
    dbType: connectDB.getDbKind() || 'unknown',
    cache: getCacheStats(),
    queue,
    circuitBreakers: getAllCircuitBreakerStates(),
    latency: {
      p50Ms: lat.p50Ms,
      p95Ms: lat.p95Ms,
      p99Ms: lat.p99Ms,
      count: lat.count,
      thresholdMs: lat.thresholdMs,
      alertActive: lat.alertActive
    },
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date()
  });
});

// Root endpoint: serve frontend if built, or API status fallback
const getPrimaryFrontendUrl = () => (
  String(process.env.FRONTEND_URL || '').split(',')[0].trim() || 'https://ganeshtrades.vercel.app'
);

app.get('/', (req, res) => {
  if (fs.existsSync(frontendIndex)) {
    return res.sendFile(frontendIndex);
  }
  res.json({
    success: true,
    message: 'Ganesh Trades API is running',
    environment: process.env.NODE_ENV || 'not set',
    version: '1.0.0',
    documentation: '/api/health',
    frontend: getPrimaryFrontendUrl()
  });
});

// Non-API routes fallback: Render is an API-only service (frontend hosted on Cloudflare Pages)
const frontendIndex = path.resolve(__dirname, '../frontend', 'dist', 'index.html');
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
    return next();
  }
  // Only serve index.html if the build artifact physically exists (e.g. monolithic dev)
  if (fs.existsSync(frontendIndex)) {
    return res.sendFile(frontendIndex, (err) => {
      if (err) {
        res.status(404).json({
          success: false,
          message: `Frontend asset unavailable. The web application is hosted at ${getPrimaryFrontendUrl()}`
        });
      }
    });
  }
  res.status(404).json({
    success: false,
    message: `Route not found. Ganesh Trades backend is an API-only service; the web application is hosted at ${getPrimaryFrontendUrl()}`
  });
});

// 404 handler for unmatched API routes
app.use((req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
    return res.status(404).json({
      success: false,
      message: `API endpoint '${req.originalUrl}' not found`
    });
  }
  next();
});

// Database offline / query timeout fallback — never return empty success payloads
app.use((err, req, res, next) => {
  if (err.code === 50 || err.codeName === 'MaxTimeMSExpired') {
    logger.warn('Database query timed out', { path: req.originalUrl ? String(req.originalUrl).split('?')[0] : undefined });
    return res.status(504).json({ success: false, code: 'DB_QUERY_TIMEOUT', message: 'Database query timed out. Please try again.' });
  }
  if (err.name === 'MongooseError' || err.name === 'MongoNetworkError' || (err.message && err.message.includes('buffering timed out'))) {
    logger.warn('Database offline — rejecting request');
    return res.status(503).json({ success: false, message: 'Service temporarily unavailable (database offline)' });
  }
  next(err);
});

// Error handler
app.use(errorHandler);

const PORT = process.env.PORT || 3000;
let server;

async function gracefulShutdown(signal) {
  logger.info('Graceful shutdown initiated', { signal });
  stopWorkerLoop();
  if (server && server.listening) {
    server.close(async () => {
      await closeCache().catch(() => {});
      await shutdownTracing().catch(() => {});
      const mongoose = require('mongoose');
      if (mongoose.connection.readyState !== 0) {
        mongoose.connection.close(false).then(() => {
          process.exit(0);
        }).catch(() => process.exit(0));
      } else {
        process.exit(0);
      }
    });
  } else {
    await closeCache().catch(() => {});
    await shutdownTracing().catch(() => {});
    process.exit(0);
  }
}

if (process.env.NODE_ENV !== 'test' && require.main === module) {
  server = app.listen(PORT, '0.0.0.0', () => {
    logger.info('Ganesh Trades API started', { port: PORT, instanceId: INSTANCE_ID });
  });
  server.requestTimeout = Math.max(5000, Number(process.env.HTTP_REQUEST_TIMEOUT_MS) || 65000);
  server.headersTimeout = Math.max(5000, Number(process.env.HTTP_HEADERS_TIMEOUT_MS) || 66000);
  server.keepAliveTimeout = Math.max(5000, Number(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS) || 65000);

  server.on('error', async (err) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`⚠️ Port ${PORT} is already in use.`);
      try {
        const http = require('http');
        const req = http.get(`http://localhost:${PORT}/api/health`, (res) => {
          let body = '';
          res.on('data', chunk => body += chunk);
          res.on('end', () => {
            try {
              const data = JSON.parse(body);
              if (data && data.success && data.message && data.message.includes('Ganesh Trades')) {
                console.log(`✅ Existing active Ganesh Trades API detected on port ${PORT}. Reusing existing backend.`);
                process.exit(0);
              } else {
                console.error(`❌ Port ${PORT} is occupied by an unrelated service.`);
                process.exit(1);
              }
            } catch (e) {
              console.error(`❌ Port ${PORT} is occupied by an unresponsive service.`);
              process.exit(1);
            }
          });
        });
        req.on('error', () => {
          console.error(`❌ Port ${PORT} is occupied by a non-HTTP service.`);
          process.exit(1);
        });
        req.setTimeout(2000, () => {
          req.destroy();
          console.error(`❌ Health check timed out on port ${PORT}.`);
          process.exit(1);
        });
      } catch (checkErr) {
        console.error(`❌ Failed to check port ${PORT}:`, checkErr.message);
        process.exit(1);
      }
    } else {
      console.error('❌ Server startup error:', err);
      process.exit(1);
    }
  });

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGUSR2', () => {
    if (server && server.listening) {
      server.close(() => {
        process.kill(process.pid, 'SIGUSR2');
      });
    } else {
      process.kill(process.pid, 'SIGUSR2');
    }
  });
}

module.exports = app;
