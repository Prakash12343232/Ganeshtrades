const request = require('supertest');
const mongoose = require('mongoose');
const axios = require('axios');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const { generateTestToken } = require('./setup');
const emailService = require('../services/emailService');

jest.mock('axios');

describe('Resend Email Notification Service', () => {
  const ORIGINAL_ENV = process.env;
  let customer;
  let customerToken;
  let product;

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.RESEND_API_KEY;
    delete process.env.ORDER_NOTIFY_EMAIL;
    delete process.env.RESEND_FROM_EMAIL;

    customer = await User.create({
      name: 'Ramesh <Test>',
      mobile: '9876501111',
      email: 'ramesh@example.com',
      password: 'Password@123',
      role: 'customer',
      address: {
        street: '12 Main Market',
        area: 'Central',
        city: 'Pune',
        pincode: '411001',
        lat: 18.5204,
        lng: 73.8567
      }
    });
    customerToken = generateTestToken(customer._id);

    product = await Product.create({
      name: 'Basmati Rice',
      category: 'rice_grains',
      price: 120,
      pricePerKg: 120,
      unit: 'kg',
      allowLooseSelling: true,
      stockGrams: 50000,
      minOrderQtyGrams: 500,
      stock: 50
    });
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('skips sending cleanly when RESEND_API_KEY is not configured', async () => {
    const res = await emailService.sendNewOrderAlert({
      order: { orderNumber: 'ORD-001', finalAmount: 240, items: [] },
      customer
    });
    expect(res.sent).toBe(false);
    expect(res.skipped).toBe(true);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('sends an owner email alert via Resend API when order is placed and escapes HTML', async () => {
    process.env.RESEND_API_KEY = 're_test_123456';
    process.env.ORDER_NOTIFY_EMAIL = 'owner@ganeshtrades.com';
    axios.post.mockResolvedValueOnce({ data: { id: 'email_123' } });

    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantityGrams: 1500, isLoose: true }],
        paymentMethod: 'upi'
      });

    expect(res.statusCode).toBe(201);
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, payload, config] = axios.post.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(config.headers.Authorization).toBe('Bearer re_test_123456');
    expect(payload.to).toEqual(['owner@ganeshtrades.com']);
    expect(payload.subject).toContain(res.body.data.orderNumber);
    expect(payload.html).toContain('Ramesh &lt;Test&gt;');
    expect(payload.html).toContain('1.5 kg');
    expect(payload.html).toContain('UPI QR / UPI ID');
  });

  it('does not fail order placement if Resend API throws an error', async () => {
    process.env.RESEND_API_KEY = 're_test_123456';
    process.env.ORDER_NOTIFY_EMAIL = 'owner@ganeshtrades.com';
    axios.post.mockRejectedValueOnce(new Error('Resend network timeout'));

    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantityGrams: 500, isLoose: true }],
        paymentMethod: 'cash'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
  });

  it('sends a UTR alert email when customer submits a UPI reference', async () => {
    process.env.RESEND_API_KEY = 're_test_123456';
    process.env.ORDER_NOTIFY_EMAIL = 'owner@ganeshtrades.com';
    axios.post.mockResolvedValueOnce({ data: { id: 'email_utr_1' } });

    const order = await Order.create({
      user: customer._id,
      items: [{ product: new mongoose.Types.ObjectId(), name: 'Toor Dal', price: 140, quantity: 1, total: 140 }],
      totalAmount: 140,
      finalAmount: 140,
      paymentMethod: 'upi',
      paymentStatus: 'pending'
    });

    const res = await request(app)
      .post(`/api/orders/${order._id}/upi-reference`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ upiReference: 'UTR9988776655' });

    expect(res.statusCode).toBe(200);
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [, payload] = axios.post.mock.calls[0];
    expect(payload.subject).toContain('UPI UTR Submitted');
    expect(payload.html).toContain('UTR9988776655');
  });
});
