const request = require('supertest');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Settlement = require('../models/Settlement');
const BackgroundJob = require('../models/BackgroundJob');
const Backup = require('../models/Backup');
const IdempotencyKey = require('../models/IdempotencyKey');
const { generateTestToken } = require('./setup');
const { withDistributedLock } = require('../utils/distributedLock');
const {
  registerJobHandler,
  enqueueJob,
  processNextJob,
  drainQueue
} = require('../services/jobQueue');
const { performBackup, restoreBackup } = require('../services/backupService');
const {
  CircuitBreaker,
  CircuitOpenError,
  getCircuitBreaker,
  resetAllCircuitBreakers
} = require('../utils/circuitBreaker');
const OtpClient = require('../utils/otpClient');
const { sendWhatsAppMessage } = require('../utils/whatsapp');

describe('Scalability, Resilience, Load Balancing, Queue & Idempotency (Items 20-25)', () => {
  let admin, adminToken, customer, customerToken, product;

  beforeEach(async () => {
    admin = await User.create({
      name: 'Scale Admin',
      mobile: '9111111111',
      password: 'password123',
      role: 'admin'
    });
    adminToken = generateTestToken(admin._id);

    customer = await User.create({
      name: 'Scale Customer',
      mobile: '9222222222',
      password: 'password123',
      role: 'customer',
      creditLimit: 5000,
      creditBalance: 500,
      pendingAmount: 200,
      whatsappConsent: true,
      address: { street: 'Test', city: 'Pune', lat: 18.557473097373734, lng: 73.92156518195121 }
    });
    customerToken = generateTestToken(customer._id);

    product = await Product.create({
      name: 'Idempotent Rice',
      category: 'rice_grains',
      price: 100,
      stock: 50
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetAllCircuitBreakers();
  });

  // ── #23: Load Balancing Health Probes ─────────────────────────────────────────
  describe('Load Balancing Health Probes (/api/health/live & /api/health/ready)', () => {
    it('returns 200 with alive status on /api/health/live', async () => {
      const res = await request(app).get('/api/health/live');
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.success).toBe(true);
      expect(res.body.status).toBe('alive');
      expect(typeof res.body.instanceId).toBe('string');
    });

    it('returns 200 with readiness diagnostics when MongoDB is connected', async () => {
      const res = await request(app).get('/api/health/ready');
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.status).toBe('ready');
      expect(res.body.database).toBe('connected');
      expect(res.body.cache).toBeDefined();
      expect(res.body.queue).toBeDefined();
      expect(res.body.circuitBreakers).toBeDefined();
    });

    it('returns 503 not_ready when MongoDB connection is disconnected', async () => {
      const desc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
      Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 0 });
      try {
        const res = await request(app).get('/api/health/ready');
        expect(res.statusCode).toBe(503);
        expect(res.body.success).toBe(false);
        expect(res.body.status).toBe('not_ready');
        expect(res.body.database).toBe('disconnected');
      } finally {
        if (desc) {
          Object.defineProperty(mongoose.connection, 'readyState', desc);
        } else {
          delete mongoose.connection.readyState;
        }
      }
    });
  });

  // ── #20 & #22: Distributed Locks across Replicas ──────────────────────────────
  describe('Distributed Locking (withDistributedLock)', () => {
    it('allows only one concurrent holder and allows re-acquisition after release', async () => {
      let releaseFirst;
      const firstDone = new Promise((resolve) => {
        releaseFirst = resolve;
      });

      const run1 = withDistributedLock('test:cron:lock', 30000, async () => {
        await firstDone;
        return 'first_ok';
      });

      // Wait briefly so run1 definitely holds the lock in MongoDB
      await new Promise((r) => setTimeout(r, 80));
      const run2 = await withDistributedLock('test:cron:lock', 30000, async () => 'second_should_skip');

      expect(run2.acquired).toBe(false);
      expect(run2.skipped).toBe(true);

      releaseFirst();
      const res1 = await run1;
      expect(res1.acquired).toBe(true);
      expect(res1.result).toBe('first_ok');

      const run3 = await withDistributedLock('test:cron:lock', 30000, async () => 'third_ok');
      expect(run3.acquired).toBe(true);
      expect(run3.result).toBe('third_ok');
    });
  });

  // ── #21: Persistent Job Queue with Exponential Backoff & Dead-Letter Retry ───
  describe('Persistent Job Queue & /api/jobs', () => {
    it('deduplicates active jobs, retries transient failures with backoff, dead-letters on exhaustion, and supports admin retry', async () => {
      let callCount = 0;
      registerJobHandler('test_flaky_job', async (payload) => {
        callCount += 1;
        if (callCount <= 2) {
          throw new Error(`Transient error #${callCount}`);
        }
        return { echoed: payload.value, attemptsUsed: callCount };
      });

      const { job, deduplicated } = await enqueueJob(
        'test_flaky_job',
        { value: 'abc' },
        { maxAttempts: 2, backoffMs: 50, dedupeKey: 'flaky:unique-1', createdBy: admin._id }
      );
      expect(deduplicated).toBe(false);

      const dup = await enqueueJob(
        'test_flaky_job',
        { value: 'abc' },
        { maxAttempts: 2, backoffMs: 50, dedupeKey: 'flaky:unique-1' }
      );
      expect(dup.deduplicated).toBe(true);
      expect(String(dup.job._id)).toBe(String(job._id));

      // Attempt 1 -> transient fail -> scheduled retry
      const outcome1 = await processNextJob();
      expect(outcome1.processed).toBe(true);
      expect(outcome1.job.status).toBe('failed');
      expect(outcome1.job.attempts).toBe(1);
      expect(outcome1.job.lastError).toContain('Transient error #1');

      await BackgroundJob.updateOne({ _id: job._id }, { $set: { nextRunAt: new Date(Date.now() - 10) } });

      // Attempt 2 -> fails and exhausts maxAttempts (2) -> dead_letter
      const outcome2 = await processNextJob();
      expect(outcome2.processed).toBe(true);
      expect(outcome2.job.status).toBe('dead_letter');
      expect(outcome2.job.attempts).toBe(2);

      // Customer cannot inspect jobs
      const custRes = await request(app)
        .get('/api/jobs')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(custRes.statusCode).toBe(403);

      // Admin inspects job list & retries dead-letter job immediately
      const listRes = await request(app)
        .get('/api/jobs?status=dead_letter')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.data.some((j) => String(j._id) === String(job._id))).toBe(true);

      const retryRes = await request(app)
        .post(`/api/jobs/${job._id}/retry?runNow=true`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.body.data.status).toBe('completed');
      expect(retryRes.body.data.result).toEqual({ echoed: 'abc', attemptsUsed: 3 });

      const detailRes = await request(app)
        .get(`/api/jobs/${job._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.body.data.status).toBe('completed');
    });

    it('queues async backup via POST /api/backups/trigger?async=true and completes via drainQueue', async () => {
      const res = await request(app)
        .post('/api/backups/trigger?async=true')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.statusCode).toBe(202);
      expect(res.body.queued).toBe(true);
      expect(res.body.job.type).toBe('backup_database');

      const results = await drainQueue({ maxJobs: 5 });
      expect(results.some((j) => j.type === 'backup_database' && j.status === 'completed')).toBe(true);
      const completedBackup = await Backup.findOne({ status: 'completed' });
      expect(completedBackup).toBeTruthy();
      expect(completedBackup.storageProvider).toBe('gridfs');
      expect(completedBackup.fileId).toBeTruthy();
    });
  });

  // ── #22: Stateless Backups Stored & Streamed from Shared GridFS ──────────────
  describe('Stateless GridFS Backups', () => {
    it('stores backups in GridFS without requiring local disk files, downloads securely, and restores', async () => {
      const backup = await performBackup('manual');
      expect(backup.status).toBe('completed');
      expect(backup.storageProvider).toBe('gridfs');
      expect(backup.fileId).toBeTruthy();

      const localPath = path.join(__dirname, '../backups', backup.filename);
      expect(fs.existsSync(localPath)).toBe(false);

      const dlRes = await request(app)
        .get(`/api/backups/download/${backup.filename}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dlRes.statusCode).toBe(200);
      expect(dlRes.headers['x-content-type-options']).toBe('nosniff');
      const parsed = JSON.parse(dlRes.text);
      expect(Array.isArray(parsed.Product)).toBe(true);
      expect(parsed.Product.some((p) => p.name === 'Idempotent Rice')).toBe(true);

      await Product.deleteMany({});
      expect(await Product.countDocuments()).toBe(0);

      await restoreBackup(backup.filename);
      expect(await Product.countDocuments()).toBe(1);
    });
  });

  // ── #24: Circuit Breakers ────────────────────────────────────────────────────
  describe('Circuit Breakers for External Services', () => {
    it('transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and ignores 4xx errors', async () => {
      const cb = new CircuitBreaker({
        name: 'unit_test_cb',
        failureThreshold: 2,
        resetTimeoutMs: 120
      });

      // Deterministic 4xx error must not trip the circuit
      const clientErr = Object.assign(new Error('Bad input'), { statusCode: 400 });
      await expect(cb.execute(async () => { throw clientErr; })).rejects.toThrow('Bad input');
      expect(cb.getState().state).toBe('CLOSED');
      expect(cb.getState().failureCount).toBe(0);

      // Two 5xx upstream failures open the circuit
      const serverErr = Object.assign(new Error('Upstream 502'), { statusCode: 502 });
      await expect(cb.execute(async () => { throw serverErr; })).rejects.toThrow('Upstream 502');
      await expect(cb.execute(async () => { throw serverErr; })).rejects.toThrow('Upstream 502');
      expect(cb.getState().state).toBe('OPEN');

      // Fail fast when OPEN without invoking upstream function
      const spy = jest.fn();
      await expect(cb.execute(spy)).rejects.toBeInstanceOf(CircuitOpenError);
      expect(spy).not.toHaveBeenCalled();

      // Wait for resetTimeoutMs -> HALF_OPEN -> probe failure re-opens
      await new Promise((r) => setTimeout(r, 140));
      expect(cb.getState().state).toBe('HALF_OPEN');
      await expect(cb.execute(async () => { throw serverErr; })).rejects.toThrow('Upstream 502');
      expect(cb.getState().state).toBe('OPEN');

      // Wait again -> HALF_OPEN -> successful probe closes circuit
      await new Promise((r) => setTimeout(r, 140));
      const val = await cb.execute(async () => 'recovered');
      expect(val).toBe('recovered');
      expect(cb.getState().state).toBe('CLOSED');
      expect(cb.getState().failureCount).toBe(0);
    });

    it('protects otpClient with circuit breaker when OTP service fails repeatedly', async () => {
      process.env.OTP_SERVICE_URL = 'http://otp-service.internal';
      process.env.OTP_SERVICE_API_KEY = 'secret-otp-key';

      const cb = getCircuitBreaker('otp_service', { failureThreshold: 2, resetTimeoutMs: 5000 });
      cb.reset();

      const postSpy = jest.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }));

      await expect(OtpClient.sendOtp('9876543210', 'login')).rejects.toThrow();
      await expect(OtpClient.sendOtp('9876543210', 'login')).rejects.toThrow();
      expect(cb.getState().state).toBe('OPEN');

      // Third attempt short-circuits with CircuitOpenError (axios.post not called a 3rd time)
      await expect(OtpClient.sendOtp('9876543210', 'login')).rejects.toMatchObject({ statusCode: 503 });
      expect(postSpy).toHaveBeenCalledTimes(2);
    });

    it('enqueues WhatsApp retry job when WhatsApp API call fails transiently', async () => {
      process.env.WHATSAPP_ACCESS_TOKEN = 'wa_token_test';
      process.env.WHATSAPP_PHONE_NUMBER_ID = 'wa_phone_123';

      const postSpy = jest.spyOn(axios, 'post').mockRejectedValue(
        Object.assign(new Error('Gateway timeout'), { response: { status: 504, data: { error: { message: 'Timeout' } } } })
      );

      const res = await sendWhatsAppMessage({
        mobile: '9222222222',
        hasConsent: true,
        text: 'Hello order update'
      });

      expect(res.sent).toBe(false);
      expect(res.retryQueued).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(1);

      const queued = await BackgroundJob.findOne({ type: 'whatsapp_notification' });
      expect(queued).toBeTruthy();
      expect(queued.status).toBe('pending');
    });
  });

  // ── #25: Idempotency Keys for Orders & Payments ──────────────────────────────
  describe('Idempotency Keys for Orders & Payments', () => {
    it('replays POST /api/orders without double-creating order or double-deducting stock', async () => {
      const payload = { items: [{ product: product._id, quantity: 4 }], paymentMethod: 'cash' };
      const key = 'order_idem_key_001';

      const res1 = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', key)
        .send(payload);
      expect(res1.statusCode).toBe(201);
      expect(res1.headers['x-idempotency-replayed']).toBeUndefined();

      const res2 = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', key)
        .send(payload);
      expect(res2.statusCode).toBe(201);
      expect(res2.headers['x-idempotency-replayed']).toBe('true');
      expect(res2.body.data._id).toBe(res1.body.data._id);

      expect(await Order.countDocuments()).toBe(1);
      const updatedProd = await Product.findById(product._id);
      expect(updatedProd.stock).toBe(46);

      // Reusing same key with different payload must fail with 409 Conflict
      const conflictRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', key)
        .send({ items: [{ product: product._id, quantity: 5 }], paymentMethod: 'cash' });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.body.code).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
    });

    it('rejects malformed Idempotency-Key header with 400 and allows CORS Idempotency-Key header', async () => {
      const badRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', 'bad key!')
        .send({ items: [{ product: product._id, quantity: 1 }], paymentMethod: 'cash' });
      expect(badRes.statusCode).toBe(400);
      expect(badRes.body.code).toBe('INVALID_IDEMPOTENCY_KEY');

      const corsRes = await request(app)
        .options('/api/orders')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'Authorization,Content-Type,Idempotency-Key');
      expect(corsRes.statusCode).toBe(204);
      expect(String(corsRes.headers['access-control-allow-headers'] || '').toLowerCase()).toContain('idempotency-key');
    });

    it('makes POST /api/payments, /api/payments/settlement, /api/payments/create-order and /api/payments/verify idempotent', async () => {
      // 1) Order + Manual Payment idempotency
      const orderRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ items: [{ product: product._id, quantity: 2 }], paymentMethod: 'cash' });
      expect(orderRes.statusCode).toBe(201);
      const cashOrderId = orderRes.body.data._id;

      const payKey = 'pay_manual_key_001';
      const payPayload = { userId: customer._id, orderId: cashOrderId, amount: 100, paymentMethod: 'cash' };

      const p1 = await request(app)
        .post('/api/payments')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', payKey)
        .send(payPayload);
      expect(p1.statusCode).toBe(201);

      const p2 = await request(app)
        .post('/api/payments')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', payKey)
        .send(payPayload);
      expect(p2.statusCode).toBe(201);
      expect(p2.headers['x-idempotency-replayed']).toBe('true');
      expect(p2.body.data._id).toBe(p1.body.data._id);
      expect(await Payment.countDocuments({ order: cashOrderId })).toBe(1);

      // 2) Settlement idempotency
      const settleKey = 'settle_key_001';
      const settlePayload = { userId: customer._id, amount: 150, paymentMethod: 'upi' };

      const s1 = await request(app)
        .post('/api/payments/settlement')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', settleKey)
        .send(settlePayload);
      expect(s1.statusCode).toBe(201);

      const s2 = await request(app)
        .post('/api/payments/settlement')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', settleKey)
        .send(settlePayload);
      expect(s2.statusCode).toBe(201);
      expect(s2.headers['x-idempotency-replayed']).toBe('true');
      expect(s2.body.data._id).toBe(s1.body.data._id);
      expect(await Settlement.countDocuments({ user: customer._id })).toBe(1);

      // 3) Gateway create-order + verify idempotency
      process.env.ALLOW_SIMULATED_PAYMENTS = 'true';
      const onlineOrderRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ items: [{ product: product._id, quantity: 1 }], paymentMethod: 'upi' });
      expect(onlineOrderRes.statusCode).toBe(201);
      const onlineOrderId = onlineOrderRes.body.data._id;

      const co1 = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', 'create_gw_order_001')
        .send({ orderId: onlineOrderId, paymentMode: 'upi' });
      expect(co1.statusCode).toBe(200);

      const co2 = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', 'create_gw_order_001')
        .send({ orderId: onlineOrderId, paymentMode: 'upi' });
      expect(co2.statusCode).toBe(200);
      expect(co2.headers['x-idempotency-replayed']).toBe('true');
      expect(co2.body.data.gatewayOrderId).toBe(co1.body.data.gatewayOrderId);

      const verifyPayload = {
        gatewayOrderId: co1.body.data.gatewayOrderId,
        gatewayPaymentId: 'pay_sim_123456',
        gatewaySignature: 'sig_sim_123456'
      };
      const v1 = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', 'verify_gw_order_001')
        .send(verifyPayload);
      expect(v1.statusCode).toBe(200);

      const v2 = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', 'verify_gw_order_001')
        .send(verifyPayload);
      expect(v2.statusCode).toBe(200);
      expect(v2.headers['x-idempotency-replayed']).toBe('true');

      expect(await IdempotencyKey.countDocuments({ status: 'completed' })).toBe(4);
    });
  });
});
