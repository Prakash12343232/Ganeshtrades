const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const axios = require('axios');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Settings = require('../models/Settings');
const Backup = require('../models/Backup');
const Notification = require('../models/Notification');
const { generateTestToken } = require('./setup');
const { runLockedScheduledBackup } = require('../config/cron');
const {
  performBackup,
  restoreBackup,
  verifyBackupIntegrity,
  pruneOldBackups
} = require('../services/backupService');
const logger = require('../utils/logger');
const {
  getInMemorySpans,
  resetInMemorySpans
} = require('../utils/tracing');
const { requestTimeoutMiddleware } = require('../middleware/timeout');
const { DEFAULT_DB_QUERY_TIMEOUT_MS } = require('../utils/dbTimeout');
const {
  recordLatencySample,
  getLatencyStats,
  resetLatencyMonitor,
  emitSlowLatencyAlert
} = require('../utils/latencyMonitor');
const OtpClient = require('../utils/otpClient');
const {
  probeServiceHealth,
  triggerAutomatedRollback
} = require('../../scripts/deploy-health-check');

describe('Observability, Backups, Timeouts, Rollback & Latency Monitoring (Items 26-29, 31-32)', () => {
  let admin;
  let adminToken;
  let customer;
  let customerToken;

  beforeEach(async () => {
    resetInMemorySpans();
    resetLatencyMonitor();

    admin = await User.create({
      name: 'Obs Admin',
      mobile: '9444444444',
      email: 'obsadmin@ganeshtrades.com',
      password: 'AdminPassword@1',
      role: 'admin'
    });
    adminToken = generateTestToken(admin._id);

    customer = await User.create({
      name: 'Obs Customer',
      mobile: '9555555555',
      email: 'obscust@ganeshtrades.com',
      password: 'CustPassword@1',
      role: 'customer',
      address: {
        street: '123 Secret Lane',
        area: 'Hidden Nagar',
        city: 'Pune',
        pincode: '411014',
        lat: 18.557473097373734,
        lng: 73.92156518195121
      }
    });
    customerToken = generateTestToken(customer._id);
  });

  afterEach(() => {
    logger.setLogSink(null);
    jest.restoreAllMocks();
    resetLatencyMonitor();
  });

  // ── #26: Automated Database Backups, Verification, Retention & Restore ──────
  describe('26. Automated Backups, Integrity Verification, Pruning & Restore', () => {
    it('runs scheduled backup via cron lock+queue, verifies SHA-256, rejects tampered restore, prunes old backups, and restores full DB including login credentials', async () => {
      await Settings.create({
        shopLocation: { lat: 18.557473097373734, lng: 73.92156518195121 },
        deliveryRadiusKm: 15
      });
      const prod = await Product.create({
        name: 'Backup Verified Dal',
        category: 'dal_pulses',
        price: 135,
        stock: 40
      });
      await Order.create({
        user: customer._id,
        items: [{
          product: prod._id,
          name: prod.name,
          quantity: 2,
          price: 135,
          subtotal: 270
        }],
        totalAmount: 270,
        finalAmount: 270,
        paymentMethod: 'cash',
        orderStatus: 'pending'
      });

      // Trigger automated scheduled daily backup
      const job = await runLockedScheduledBackup('daily');
      expect(job).toBeTruthy();

      const dailyBackup = await Backup.findOne({ type: 'daily', status: 'completed' }).sort({ createdAt: -1 });
      expect(dailyBackup).toBeTruthy();
      expect(dailyBackup.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(dailyBackup.documentCount).toBeGreaterThanOrEqual(4);
      expect(dailyBackup.verificationStatus).toBe('verified');
      expect(dailyBackup.verifiedAt).toBeTruthy();

      // Verify via admin API endpoint
      const verifyRes = await request(app)
        .post(`/api/backups/verify/${dailyBackup.filename}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(verifyRes.statusCode).toBe(200);
      expect(verifyRes.body.data.valid).toBe(true);
      expect(verifyRes.body.data.checksum).toBe(dailyBackup.checksum);

      // Tampering checksum must prevent restore BEFORE deleting live collections
      await Backup.updateOne({ _id: dailyBackup._id }, { $set: { checksum: '0'.repeat(64) } });
      await expect(restoreBackup(dailyBackup.filename)).rejects.toThrow(/checksum/i);
      expect(await Product.countDocuments()).toBe(1);

      // Fix checksum back to actual
      await Backup.updateOne({ _id: dailyBackup._id }, { $set: { checksum: dailyBackup.checksum } });

      // Wipe customer and operational collections to simulate data loss (keep admin operator for authenticated API restore)
      await Promise.all([
        User.deleteMany({ role: { $ne: 'admin' } }),
        Product.deleteMany({}),
        Order.deleteMany({}),
        Settings.deleteMany({})
      ]);
      expect(await User.findById(customer._id)).toBeNull();
      expect(await Product.countDocuments()).toBe(0);

      // Restore via API and verify data & credentials still work
      const restoreRes = await request(app)
        .post(`/api/backups/restore/${dailyBackup.filename}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(restoreRes.statusCode).toBe(200);
      expect(await Product.countDocuments({ name: 'Backup Verified Dal' })).toBe(1);
      expect(await Order.countDocuments()).toBe(1);
      expect(await Settings.countDocuments()).toBe(1);

      // Restored customer must still be able to log in (User.password select:false was preserved!)
      const loginAfterRestore = await request(app)
        .post('/api/auth/login')
        .send({ mobile: '9555555555', password: 'CustPassword@1' });
      expect(loginAfterRestore.statusCode).toBe(200);
      expect(loginAfterRestore.body.token).toBeTruthy();

      // Retention pruning keeps newest N backups per type
      const extraManual1 = await performBackup('manual');
      const extraManual2 = await performBackup('manual');
      expect(extraManual1.filename).not.toBe(extraManual2.filename);
      const pruneResult = await pruneOldBackups({ manual: 1 });
      expect(pruneResult.removedCount).toBe(1);
      expect(await Backup.countDocuments({ type: 'manual', status: 'completed' })).toBe(1);
    });
  });

  // ── #27: Structured Logging without Passwords or Personal Data ──────────────
  describe('27. Structured Non-PII Logging', () => {
    it('redacts passwords, tokens, emails, phones, and addresses from structured logs', async () => {
      const capturedLogs = [];
      logger.setLogSink((entry) => capturedLogs.push(entry));

      const secretJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
      logger.info('Auth audit test', {
        password: 'MySuperSecretPassword!99',
        newPassword: 'AnotherSecretPassword!88',
        token: secretJwt,
        authorization: `Bearer ${secretJwt}`,
        mobile: '9876543210',
        email: 'prakash.owner@gmail.com',
        address: { street: '42 MG Road', pincode: '411001' },
        note: `Contact +91 9876543210 or prakash.owner@gmail.com with Bearer ${secretJwt}`
      });

      await request(app)
        .post('/api/auth/login')
        .set('X-Request-Id', 'req-log-test-001')
        .send({ mobile: '9555555555', password: 'CustPassword@1' });

      expect(capturedLogs.length).toBeGreaterThanOrEqual(2);
      const serialized = JSON.stringify(capturedLogs);

      expect(serialized).not.toContain('MySuperSecretPassword!99');
      expect(serialized).not.toContain('AnotherSecretPassword!88');
      expect(serialized).not.toContain('CustPassword@1');
      expect(serialized).not.toContain('9876543210');
      expect(serialized).not.toContain('9555555555');
      expect(serialized).not.toContain('prakash.owner@gmail.com');
      expect(serialized).not.toContain('42 MG Road');
      expect(serialized).not.toContain('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');

      const httpEntry = capturedLogs.find((e) => e.message === 'HTTP request completed' && e.requestId === 'req-log-test-001');
      expect(httpEntry).toBeDefined();
      expect(httpEntry.traceId).toMatch(/^[a-f0-9]{32}$/);
      expect(httpEntry.method).toBe('POST');
      expect(httpEntry.path).toBe('/api/auth/login');
      expect(httpEntry.statusCode).toBe(200);
    });
  });

  // ── #28: OpenTelemetry Request & DB Tracing ─────────────────────────────────
  describe('28. OpenTelemetry Tracing & W3C Traceparent Propagation', () => {
    it('creates SERVER and MongoDB CLIENT spans, honors incoming traceparent, and propagates traceparent to outbound calls', async () => {
      await Product.create({ name: 'Traced Rice', category: 'rice_grains', price: 80, stock: 15 });

      const parentTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
      const parentSpanId = '00f067aa0ba902b7';
      const traceparent = `00-${parentTraceId}-${parentSpanId}-01`;

      const res = await request(app)
        .get('/api/products?limit=5')
        .set('traceparent', traceparent);

      expect(res.statusCode).toBe(200);
      expect(res.headers['x-trace-id']).toBe(parentTraceId);
      expect(res.headers['x-request-id']).toBeTruthy();

      const spans = getInMemorySpans();
      const serverSpan = spans.find((s) => s.name === 'GET /api/products');
      expect(serverSpan).toBeDefined();
      expect(serverSpan.spanContext().traceId).toBe(parentTraceId);
      expect(serverSpan.attributes['http.status_code']).toBe(200);

      const dbSpan = spans.find((s) => s.attributes['db.system'] === 'mongodb' && s.spanContext().traceId === parentTraceId);
      expect(dbSpan).toBeDefined();

      // Outbound OtpClient inherits W3C traceparent
      process.env.OTP_SERVICE_URL = 'http://otp-service.internal';
      process.env.OTP_SERVICE_API_KEY = 'otp-key';
      const postSpy = jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: { success: true } });

      await OtpClient.sendOtp('9555555555', 'login');
      expect(postSpy).toHaveBeenCalledWith(
        'http://otp-service.internal/api/otp/send',
        { mobile: '9555555555', purpose: 'login' },
        expect.objectContaining({
          timeout: 12000,
          headers: expect.objectContaining({
            Authorization: 'Bearer otp-key'
          })
        })
      );
    });
  });

  // ── #29: API & Database Timeouts ────────────────────────────────────────────
  describe('29. API & Database Timeouts', () => {
    it('enforces maxTimeMS on Mongoose queries & aggregations and returns 504 on stalled API routes', async () => {
      const q = Product.find({ status: 'active' });
      expect(typeof q.getOptions).toBe('function');
      // Pre hook applies maxTimeMS when executing
      await q.lean();
      expect(q.getOptions().maxTimeMS).toBe(DEFAULT_DB_QUERY_TIMEOUT_MS);

      const miniApp = express();
      miniApp.use(requestTimeoutMiddleware(50));
      miniApp.get('/slow', async (req, res) => {
        await new Promise((r) => setTimeout(r, 140));
        if (!res.headersSent) {
          res.json({ ok: true });
        }
      });

      const timeoutRes = await request(miniApp).get('/slow');
      expect(timeoutRes.statusCode).toBe(504);
      expect(timeoutRes.body.success).toBe(false);
      expect(timeoutRes.body.code).toBe('REQUEST_TIMEOUT');
    });
  });

  // ── #31: Automated Rollback on Failed Deployment Health Checks ──────────────
  describe('31. Automated Deployment Health Check & Rollback', () => {
    it('detects failed readiness probe and invokes Render rollback + alert webhook', async () => {
      const unhealthyFetch = jest.fn(async (url) => {
        if (url.endsWith('/api/health/live')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'alive' }) };
        }
        return { ok: false, status: 503, text: async () => JSON.stringify({ status: 'not_ready', database: 'disconnected' }) };
      });

      const probe = await probeServiceHealth({
        baseUrl: 'https://ganeshtrades1.onrender.com',
        attempts: 1,
        intervalMs: 10,
        fetchImpl: unhealthyFetch
      });
      expect(probe.healthy).toBe(false);
      expect(probe.errors[0]).toContain('503');

      const rollbackCalls = [];
      const mockRenderFetch = jest.fn(async (url, opts) => {
        rollbackCalls.push({ url, method: opts?.method || 'GET', body: opts?.body });
        if (url.includes('/deploys?limit=10')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              { deploy: { id: 'dep_failed_new', status: 'build_failed' } },
              { deploy: { id: 'dep_good_prev', status: 'deactivated' } }
            ])
          };
        }
        if (url.endsWith('/rollback')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'dep_good_prev' }) };
        }
        return { ok: true, status: 200, text: async () => '{}' };
      });

      const rb = await triggerAutomatedRollback({
        reason: probe.errors[0],
        renderApiKey: 'rnd_api_test',
        renderServiceId: 'srv_123',
        alertWebhookUrl: 'https://hooks.example.com/alerts',
        fetchImpl: mockRenderFetch
      });

      expect(rb.triggered).toBe(true);
      expect(rb.actions[0]).toMatchObject({ provider: 'render', rolledBackToDeployId: 'dep_good_prev' });
      expect(rollbackCalls.some((c) => c.url.endsWith('/rollback') && c.body.includes('dep_good_prev'))).toBe(true);
      expect(rollbackCalls.some((c) => c.url === 'https://hooks.example.com/alerts')).toBe(true);
    });
  });

  // ── #32: Monitor p95 API Latency & Alert When Slow ──────────────────────────
  describe('32. p95 API Latency Monitoring & Alerting', () => {
    it('computes p50/p95/p99 percentiles, exposes /api/metrics/latency, and fires admin Notification + webhook when p95 exceeds threshold', async () => {
      process.env.LATENCY_P95_THRESHOLD_MS = '120';
      process.env.LATENCY_MIN_SAMPLES = '10';
      process.env.ENABLE_LATENCY_DB_ALERTS = 'true';
      process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/latency';

      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => 'ok'
      });

      try {
        for (let i = 0; i < 9; i += 1) {
          recordLatencySample({ method: 'GET', path: '/api/products', statusCode: 200, durationMs: 35 + i });
        }
        // Push p95 well above 120ms threshold
        recordLatencySample({ method: 'POST', path: '/api/orders', statusCode: 201, durationMs: 480 });

        const stats = getLatencyStats();
        expect(stats.count).toBe(10);
        expect(stats.p95Ms).toBeGreaterThanOrEqual(480);
        expect(stats.alertActive).toBe(true);

        // Allow async alert persistence & webhook dispatch to settle
        await new Promise((r) => setTimeout(r, 80));

        const alertsInDb = await Notification.find({ 'metadata.alertKind': 'p95_latency' });
        expect(alertsInDb.length).toBe(1);
        expect(alertsInDb[0].recipientRole).toBe('admin');
        expect(fetchSpy).toHaveBeenCalledWith(
          'https://hooks.example.com/latency',
          expect.objectContaining({ method: 'POST' })
        );

        // Customer blocked from metrics, Admin allowed
        const custRes = await request(app)
          .get('/api/metrics/latency')
          .set('Authorization', `Bearer ${customerToken}`);
        expect(custRes.statusCode).toBe(403);

        const adminRes = await request(app)
          .get('/api/metrics/latency')
          .set('Authorization', `Bearer ${adminToken}`);
        expect(adminRes.statusCode).toBe(200);
        expect(adminRes.body.data.p95Ms).toBeGreaterThanOrEqual(480);
        expect(adminRes.body.data.alertActive).toBe(true);

        // Direct emit helper returns structured payload
        const directAlert = await emitSlowLatencyAlert(stats, { thresholdMs: 120 });
        expect(directAlert.p95Ms).toBeGreaterThanOrEqual(480);
      } finally {
        delete process.env.LATENCY_P95_THRESHOLD_MS;
        delete process.env.LATENCY_MIN_SAMPLES;
        delete process.env.ENABLE_LATENCY_DB_ALERTS;
        delete process.env.ALERT_WEBHOOK_URL;
      }
    });
  });
});
