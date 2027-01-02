const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const connectDB = require('./config/db');
const otpRoutes = require('./routes/otpRoutes');

const app = express();

// Trust Render/Vercel reverse proxies so per-IP rate limits key off the real client
app.set('trust proxy', 1);

// Security Middlewares
app.use(helmet());

// CORS configuration (allow requests from Ganesh Backend or configurable origin)
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

// Allow traceparent & X-Request-Id headers in CORS
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin) || process.env.NODE_ENV !== 'production') {
        return callback(null, true);
      }
      return callback(new Error('Blocked by CORS policy'));
    },
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'Authorization', 'traceparent', 'tracestate', 'X-Request-Id']
  })
);

// Propagate W3C traceparent + request ID + structured non-PII logging + request timeout
app.use((req, res, next) => {
  const crypto = require('crypto');
  const requestId = req.get('x-request-id') || crypto.randomUUID();
  const traceparent = req.get('traceparent') || '';
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i.exec(traceparent.trim());
  const traceId = match ? match[1] : null;
  res.setHeader('X-Request-Id', requestId);
  if (traceId) res.setHeader('X-Trace-Id', traceId);

  const timeoutMs = Math.max(1000, Number(process.env.OTP_REQUEST_TIMEOUT_MS) || 15000);
  const timer = setTimeout(() => {
    if (!res.headersSent && !res.writableEnded) {
      res.status(504).json({ success: false, code: 'REQUEST_TIMEOUT', message: 'OTP request timed out' });
    }
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  const start = Date.now();
  res.on('finish', () => {
    clearTimeout(timer);
    if (process.env.NODE_ENV !== 'test') {
      process.stdout.write(`${JSON.stringify({
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 500 ? 'error' : 'info',
        service: 'ganesh-trades-otp-server',
        requestId,
        ...(traceId ? { traceId } : {}),
        method: req.method,
        path: String(req.originalUrl || req.url || '/').split('?')[0],
        statusCode: res.statusCode,
        durationMs: Date.now() - start
      })}\n`);
    }
  });
  res.on('close', () => clearTimeout(timer));
  next();
});

// Body Parser Middleware
app.use(express.json({ limit: '10kb' }));

// Mount API Routes
app.use('/api', otpRoutes);

// Global Error Handler (never log OTPs, API keys, or unmasked mobile numbers)
app.use((err, req, res, next) => {
  if (process.env.NODE_ENV !== 'test') {
    process.stderr.write(`${JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      service: 'ganesh-trades-otp-server',
      path: String(req.originalUrl || req.url || '/').split('?')[0],
      message: err?.message || 'Unhandled OTP error'
    })}\n`);
  }
  res.status(500).json({
    success: false,
    message: 'Internal OTP Server Error'
  });
});

const PORT = process.env.PORT || 5001;

// Start Server if not imported by test suite
if (process.env.NODE_ENV !== 'test') {
  connectDB().then(() => {
    const server = app.listen(PORT, () => {
      console.log(`🚀 [OTP SERVER] Running on port ${PORT} in ${process.env.NODE_ENV || 'development'} mode`);
    });
    server.requestTimeout = 20000;
    server.headersTimeout = 21000;
    server.keepAliveTimeout = 65000;
  }).catch((err) => {
    console.error('❌ Failed to connect to MongoDB, exiting:', err.message);
    process.exit(1);
  });
}

module.exports = app;
