const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../server');
const User = require('../models/User');
const Order = require('../models/Order');
const Settings = require('../models/Settings');
const Notification = require('../models/Notification');
const { generateTestToken } = require('./setup');

describe('Manual UPI QR/ID & Cashfree Toggle Settings', () => {
  let admin;
  let customer;
  let adminToken;
  let customerToken;
  let order;

  beforeEach(async () => {
    admin = await User.create({
      name: 'Owner Admin',
      mobile: '9876500001',
      email: 'owner@ganeshtrades.com',
      password: 'Password@123',
      role: 'admin'
    });
    customer = await User.create({
      name: 'UPI Customer',
      mobile: '9876500002',
      email: 'upicust@ganeshtrades.com',
      password: 'Password@123',
      role: 'customer',
      pendingAmount: 350
    });
    adminToken = generateTestToken(admin._id);
    customerToken = generateTestToken(customer._id);

    order = await Order.create({
      user: customer._id,
      items: [{ product: new mongoose.Types.ObjectId(), name: 'Basmati Rice', price: 175, quantity: 2, total: 350 }],
      totalAmount: 350,
      finalAmount: 350,
      paymentMethod: 'upi',
      paymentStatus: 'pending'
    });
  });

  it('defaults isCashfreeEnabled to false and supports saving UPI ID & Cashfree toggle via /api/settings', async () => {
    const initial = await request(app).get('/api/settings');
    expect(initial.statusCode).toBe(200);
    expect(initial.body.data.isCashfreeEnabled).toBe(false);

    // Rejects invalid UPI ID
    const badUpi = await request(app)
      .put('/api/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ upiId: 'not-a-upi-id' });
    expect(badUpi.statusCode).toBe(400);

    // Saves valid UPI ID while keeping Cashfree OFF
    const saved = await request(app)
      .put('/api/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        upiId: 'ganeshtrades@okicici',
        upiMerchantName: 'Ganesh Trades Store',
        isCashfreeEnabled: false
      });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data.upiId).toBe('ganeshtrades@okicici');
    expect(saved.body.data.upiMerchantName).toBe('Ganesh Trades Store');
    expect(saved.body.data.isCashfreeEnabled).toBe(false);

    const doc = await Settings.findOne().lean();
    expect(doc.upiId).toBe('ganeshtrades@okicici');
    expect(doc.isCashfreeEnabled).toBe(false);
  });

  it('saves customer UPI UTR reference while keeping order paymentStatus pending until admin confirms in bank', async () => {
    const badRef = await request(app)
      .post(`/api/orders/${order._id}/upi-reference`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ upiReference: '12' });
    expect(badRef.statusCode).toBe(400);

    const res = await request(app)
      .post(`/api/orders/${order._id}/upi-reference`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ upiReference: '432198765432' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.upiReference).toBe('432198765432');
    expect(res.body.data.paymentStatus).toBe('pending');

    const freshOrder = await Order.findById(order._id);
    expect(freshOrder.paymentStatus).toBe('pending');
    expect(freshOrder.upiReference).toBe('432198765432');

    const adminNotif = await Notification.findOne({ recipientRole: 'admin', type: 'payment' });
    expect(adminNotif).toBeTruthy();
    expect(adminNotif.message).toContain('432198765432');

    // Admin checks bank and records UPI payment -> now order becomes paid
    const confirmRes = await request(app)
      .post('/api/payments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userId: customer._id,
        orderId: order._id,
        amount: 350,
        paymentMethod: 'upi',
        notes: 'Bank verified UTR 432198765432'
      });
    expect(confirmRes.statusCode).toBe(201);

    const paidOrder = await Order.findById(order._id);
    expect(paidOrder.paymentStatus).toBe('paid');
  });
});
