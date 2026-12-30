const crypto = require('crypto');
const request = require('supertest');
const mongoose = require('mongoose');
const { Cashfree } = require('cashfree-pg');
const app = require('../server');
const User = require('../models/User');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const WebhookEvent = require('../models/WebhookEvent');
const Settings = require('../models/Settings');
const { generateTestToken } = require('./setup');

describe('Cashfree Payment Gateway Integration', () => {
  const TEST_APP_ID = 'TEST_APP_12345';
  const TEST_SECRET = 'cfsk_test_secret_key_987654321';

  let customer;
  let token;
  let order;

  let createOrderSpy;
  let fetchOrderSpy;
  let fetchPaymentsSpy;

  beforeEach(async () => {
    process.env.CASHFREE_APP_ID = TEST_APP_ID;
    process.env.CASHFREE_SECRET_KEY = TEST_SECRET;
    process.env.CASHFREE_ENV = 'sandbox';
    process.env.ALLOW_SIMULATED_PAYMENTS = 'false';

    await Settings.create({ isCashfreeEnabled: true });

    customer = await User.create({
      name: 'Cashfree Tester',
      mobile: '9876543210',
      email: 'cashfree@ganeshtrades.com',
      password: 'Password@123',
      role: 'customer',
      pendingAmount: 500
    });
    token = generateTestToken(customer._id);

    order = await Order.create({
      user: customer._id,
      items: [{ product: new mongoose.Types.ObjectId(), name: 'Toor Dal', price: 250, quantity: 2, total: 500 }],
      totalAmount: 500,
      finalAmount: 500,
      paymentMethod: 'upi',
      paymentStatus: 'pending'
    });

    createOrderSpy = jest.spyOn(Cashfree.prototype, 'PGCreateOrder').mockImplementation(async (reqBody) => ({
      data: {
        cf_order_id: 'cf_ord_1001',
        order_id: reqBody.order_id,
        order_amount: reqBody.order_amount,
        order_currency: reqBody.order_currency,
        order_status: 'ACTIVE',
        payment_session_id: `session_${reqBody.order_id}`
      }
    }));

    fetchOrderSpy = jest.spyOn(Cashfree.prototype, 'PGFetchOrder').mockResolvedValue({
      data: {
        cf_order_id: 'cf_ord_1001',
        order_id: 'gt_mock',
        order_amount: 500,
        order_currency: 'INR',
        order_status: 'ACTIVE'
      }
    });

    fetchPaymentsSpy = jest.spyOn(Cashfree.prototype, 'PGOrderFetchPayments').mockResolvedValue({
      data: [
        {
          cf_payment_id: 'cf_pay_999001',
          payment_status: 'SUCCESS',
          payment_group: 'upi'
        }
      ]
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;
    delete process.env.CASHFREE_ENV;
    delete process.env.ALLOW_SIMULATED_PAYMENTS;
  });

  it('refuses Cashfree initiation when store isCashfreeEnabled toggle is OFF (default)', async () => {
    await Settings.updateMany({}, { $set: { isCashfreeEnabled: false } });

    const res = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'upi' });

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CASHFREE_DISABLED');
    expect(createOrderSpy).not.toHaveBeenCalled();
  });

  it('creates a Cashfree PG order, returns paymentSessionId without leaking secrets, and reuses active session', async () => {
    const res = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'upi' });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.gateway).toBe('cashfree');
    expect(res.body.data.cashfreeMode).toBe('sandbox');
    expect(res.body.data.paymentSessionId).toMatch(/^session_gt_/);
    expect(res.body.data.gatewayOrderId).toMatch(/^gt_/);
    expect(res.body.data.amount).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(TEST_SECRET);
    expect(JSON.stringify(res.body)).not.toContain(TEST_APP_ID);
    expect(createOrderSpy).toHaveBeenCalledTimes(1);

    // Retry while Cashfree session is still ACTIVE -> reuses same gatewayOrderId & session
    const retryRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'debit_card' });

    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.body.data.gatewayOrderId).toBe(res.body.data.gatewayOrderId);
    expect(retryRes.body.data.paymentSessionId).toBe(res.body.data.paymentSessionId);
    expect(createOrderSpy).toHaveBeenCalledTimes(1);
    expect(fetchOrderSpy).toHaveBeenCalledWith(res.body.data.gatewayOrderId, undefined, undefined, expect.any(Object));
  });

  it('does NOT fulfill order when PGFetchOrder returns ACTIVE, and fulfills once PGFetchOrder returns PAID', async () => {
    const initRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'upi' });
    const { gatewayOrderId } = initRes.body.data;

    // 1. PGFetchOrder still ACTIVE -> reject fulfillment
    fetchOrderSpy.mockResolvedValueOnce({
      data: {
        cf_order_id: 'cf_ord_1001',
        order_id: gatewayOrderId,
        order_amount: 500,
        order_currency: 'INR',
        order_status: 'ACTIVE'
      }
    });

    const unverifiedRes = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ gatewayOrderId });
    expect(unverifiedRes.statusCode).toBe(400);
    expect(unverifiedRes.body.status).toBe('ACTIVE');

    const unpaidOrder = await Order.findById(order._id);
    expect(unpaidOrder.paymentStatus).toBe('pending');

    // 2. PGFetchOrder returns PAID -> settle order and deduct pendingAmount
    fetchOrderSpy.mockResolvedValueOnce({
      data: {
        cf_order_id: 'cf_ord_1001',
        order_id: gatewayOrderId,
        order_amount: 500,
        order_currency: 'INR',
        order_status: 'PAID'
      }
    });

    const verifiedRes = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ gatewayOrderId });
    expect(verifiedRes.statusCode).toBe(200);
    expect(verifiedRes.body.status).toBe('PAID');
    expect(verifiedRes.body.data.cfPaymentId).toBe('cf_pay_999001');
    expect(fetchPaymentsSpy).toHaveBeenCalledTimes(1);

    const paidOrder = await Order.findById(order._id);
    expect(paidOrder.paymentStatus).toBe('paid');

    const freshUser = await User.findById(customer._id);
    expect(freshUser.pendingAmount).toBe(0);
  });

  it('rejects verification on amount mismatch from gateway', async () => {
    const initRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'upi' });
    const { gatewayOrderId } = initRes.body.data;

    fetchOrderSpy.mockResolvedValueOnce({
      data: {
        cf_order_id: 'cf_ord_1001',
        order_id: gatewayOrderId,
        order_amount: 100, // Mismatch vs 500
        order_currency: 'INR',
        order_status: 'PAID'
      }
    });

    const res = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ gatewayOrderId });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/amount mismatch/i);

    const stillPending = await Order.findById(order._id);
    expect(stillPending.paymentStatus).toBe('pending');
  });

  it('verifies Cashfree webhook raw-body HMAC signature, re-fetches order, fulfills once, and deduplicates retries', async () => {
    const initRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'upi' });
    const { gatewayOrderId } = initRes.body.data;

    // Preserve exact decimals (500.00) in rawBody — verifies express.raw() is mounted before express.json()!
    const rawBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: '2026-12-29T11:30:00+05:30',
      data: {
        order: { order_id: gatewayOrderId, order_amount: 500.00 },
        payment: { cf_payment_id: 'cf_wh_pay_777', payment_status: 'SUCCESS', payment_group: 'upi' }
      }
    }).replace('"order_amount":500', '"order_amount":500.00');

    const timestamp = String(Math.floor(Date.now() / 1000));
    const validSig = crypto
      .createHmac('sha256', TEST_SECRET)
      .update(`${timestamp}${rawBody}`)
      .digest('base64');

    // 1. Invalid signature is rejected with 400
    const badRes = await request(app)
      .post('/api/payments/cashfree/webhook')
      .set('Content-Type', 'application/json')
      .set('x-webhook-signature', 'invalid_sig')
      .set('x-webhook-timestamp', timestamp)
      .send(rawBody);
    expect(badRes.statusCode).toBe(400);

    // 2. Valid signature re-fetches order and fulfills
    fetchOrderSpy.mockResolvedValueOnce({
      data: {
        cf_order_id: 'cf_ord_1001',
        order_id: gatewayOrderId,
        order_amount: 500,
        order_currency: 'INR',
        order_status: 'PAID'
      }
    });

    const whRes1 = await request(app)
      .post('/api/payments/cashfree/webhook')
      .set('Content-Type', 'application/json')
      .set('x-webhook-signature', validSig)
      .set('x-webhook-timestamp', timestamp)
      .set('x-idempotency-key', 'cf_idem_evt_1')
      .send(rawBody);

    expect(whRes1.statusCode).toBe(200);
    expect(whRes1.body.success).toBe(true);

    const paidOrder = await Order.findById(order._id);
    expect(paidOrder.paymentStatus).toBe('paid');
    const freshUser = await User.findById(customer._id);
    expect(freshUser.pendingAmount).toBe(0);

    // 3. Duplicate webhook delivery with same x-idempotency-key is deduplicated cleanly
    const whRes2 = await request(app)
      .post('/api/payments/cashfree/webhook')
      .set('Content-Type', 'application/json')
      .set('x-webhook-signature', validSig)
      .set('x-webhook-timestamp', timestamp)
      .set('x-idempotency-key', 'cf_idem_evt_1')
      .send(rawBody);

    expect(whRes2.statusCode).toBe(200);
    expect(whRes2.body.duplicate).toBe(true);
    expect(await WebhookEvent.countDocuments({ eventKey: 'cf_idem_evt_1' })).toBe(1);
    expect((await User.findById(customer._id)).pendingAmount).toBe(0);
  });

  it('marks pending payment failed on PAYMENT_FAILED_WEBHOOK', async () => {
    const initRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order._id, paymentMode: 'upi' });
    const { gatewayOrderId } = initRes.body.data;

    const rawBody = JSON.stringify({
      type: 'PAYMENT_FAILED_WEBHOOK',
      data: {
        order: { order_id: gatewayOrderId, order_amount: 500 },
        payment: { cf_payment_id: 'cf_wh_fail_1', payment_status: 'FAILED' },
        error_details: {
          error_code: 'bank_declined',
          error_reason: 'insufficient_funds',
          error_source: 'bank'
        }
      }
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sig = crypto.createHmac('sha256', TEST_SECRET).update(`${timestamp}${rawBody}`).digest('base64');

    const res = await request(app)
      .post('/api/payments/cashfree/webhook')
      .set('Content-Type', 'application/json')
      .set('x-webhook-signature', sig)
      .set('x-webhook-timestamp', timestamp)
      .set('x-idempotency-key', 'cf_idem_fail_1')
      .send(rawBody);

    expect(res.statusCode).toBe(200);
    const payment = await Payment.findOne({ gatewayOrderId });
    expect(payment.paymentStatus).toBe('failed');
    expect(payment.notes).toMatch(/insufficient_funds/);
  });

  it('rejects online payment initiation when customer lacks a 10-digit mobile number', async () => {
    const googleUser = await User.create({
      name: 'Google No Phone',
      email: 'nophone@example.com',
      googleId: 'g_12345',
      authProvider: 'google',
      role: 'customer',
      pendingAmount: 200
    });
    const gToken = generateTestToken(googleUser._id);
    const gOrder = await Order.create({
      user: googleUser._id,
      items: [{ product: new mongoose.Types.ObjectId(), name: 'Sugar', price: 100, quantity: 2, total: 200 }],
      totalAmount: 200,
      finalAmount: 200,
      paymentMethod: 'upi',
      paymentStatus: 'pending'
    });

    const res = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${gToken}`)
      .send({ orderId: gOrder._id, paymentMode: 'upi' });

    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/10-digit mobile number/i);
  });

  it('refuses payment initiation in production when Cashfree credentials are missing', async () => {
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      const res = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderId: order._id, paymentMode: 'upi' });

      expect(res.statusCode).toBe(503);
      expect(res.body.message).toMatch(/CASHFREE_APP_ID/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('infers sandbox mode for TEST App ID even in NODE_ENV=production when CASHFREE_ENV is unset', async () => {
    delete process.env.CASHFREE_ENV;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      const res = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderId: order._id, paymentMode: 'upi' });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.cashfreeMode).toBe('sandbox');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
