const request = require('supertest');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const CreditTransaction = require('../models/CreditTransaction');
const Settlement = require('../models/Settlement');
const KhataAuditLog = require('../models/KhataAuditLog');
const Notification = require('../models/Notification');
const { generateTestToken } = require('./setup');

describe('Phase 2 — Customer Khata Lock / Unlock Control & Safeguards', () => {
  let admin, manager, customer, adminToken, managerToken, customerToken, product;

  beforeEach(async () => {
    admin = await User.create({ name: 'Admin', mobile: '9111111101', password: 'password123', role: 'admin' });
    manager = await User.create({ name: 'Manager', mobile: '9111111102', password: 'password123', role: 'manager' });
    customer = await User.create({
      name: 'Hotel Customer',
      mobile: '9111111103',
      password: 'password123',
      role: 'customer',
      customerType: 'hotel',
      creditLimit: 5000,
      creditBalance: 1200,
      pendingAmount: 200,
      address: { street: 'MG Road', city: 'Pune', lat: 18.557473097373734, lng: 73.92156518195121 }
    });

    adminToken = generateTestToken(admin._id);
    managerToken = generateTestToken(manager._id);
    customerToken = generateTestToken(customer._id);

    product = await Product.create({
      name: 'Basmati Rice 5kg',
      category: 'rice_grains',
      price: 500,
      wholesalePrice: 450,
      stock: 50
    });
  });

  test('lists registered customers with Khata balance, status, and last payment date', async () => {
    await Settlement.create({
      user: customer._id,
      amount: 300,
      paymentMethod: 'cash',
      receivedBy: admin._id
    });

    const res = await request(app)
      .get('/api/khata/customers')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.summary.totalCustomers).toBeGreaterThanOrEqual(1);
    const row = res.body.data.find((c) => String(c._id) === String(customer._id));
    expect(row).toBeDefined();
    expect(row.creditBalance).toBe(1200);
    expect(row.khataLocked).toBe(false);
    expect(row.lastPaymentDate).toBeTruthy();
  });

  test('enforces admin-only RBAC on lock and unlock endpoints', async () => {
    const mgrLock = await request(app)
      .post(`/api/khata/${customer._id}/lock`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Overdue payment' });
    expect(mgrLock.statusCode).toBe(403);

    const custLock = await request(app)
      .post(`/api/khata/${customer._id}/lock`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ reason: 'Self lock attempt' });
    expect(custLock.statusCode).toBe(403);
  });

  test('requires valid lock reason and blocks credit orders while preserving login, history, and COD/online orders', async () => {
    // Missing/short reason rejected
    const badLock = await request(app)
      .post(`/api/khata/${customer._id}/lock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'no' });
    expect(badLock.statusCode).toBe(400);

    // Seed an existing CreditTransaction & Order before locking
    const oldOrder = await Order.create({
      user: customer._id,
      items: [{ product: product._id, name: product.name, price: 450, quantity: 1, total: 450 }],
      totalAmount: 450,
      finalAmount: 450,
      paymentMethod: 'credit',
      paymentStatus: 'pending',
      orderStatus: 'delivered',
      deliveryAddress: customer.address
    });
    await CreditTransaction.create({
      user: customer._id,
      amount: 450,
      type: 'debit',
      description: 'Existing Khata bill',
      referenceOrder: oldOrder._id,
      loggedBy: admin._id
    });

    // Admin locks Khata
    const lockRes = await request(app)
      .post(`/api/khata/${customer._id}/lock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Overdue balance for 45 days' });

    expect(lockRes.statusCode).toBe(200);
    expect(lockRes.body.data.customer.khataLocked).toBe(true);
    expect(lockRes.body.data.customer.khataLockReason).toBe('Overdue balance for 45 days');

    // Notification & KhataAuditLog recorded
    const notifs = await Notification.find({ recipient: customer._id, type: 'khata' });
    expect(notifs.length).toBe(1);
    const logs = await KhataAuditLog.find({ customer: customer._id });
    expect(logs.length).toBe(1);
    expect(logs[0].action).toBe('locked');
    expect(logs[0].outstandingBalanceAtAction).toBe(1200);

    // Customer can STILL log in and view profile/order history
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(meRes.statusCode).toBe(200);
    expect(meRes.body.user.khataLocked).toBe(true);
    expect(meRes.body.user.creditBalance).toBe(1200);

    const myOrdersRes = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(myOrdersRes.statusCode).toBe(200);
    expect(myOrdersRes.body.data.length).toBeGreaterThanOrEqual(1);

    // Credit order MUST be blocked with 403 KHATA_LOCKED & stock untouched
    const creditOrderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantity: 2 }],
        paymentMethod: 'credit'
      });
    expect(creditOrderRes.statusCode).toBe(403);
    expect(creditOrderRes.body.code).toBe('KHATA_LOCKED');

    const productAfterBlocked = await Product.findById(product._id);
    expect(productAfterBlocked.stock).toBe(50);

    // COD / Cash, UPI, and Card orders MUST still succeed while Khata is locked
    const cashOrderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantity: 2 }],
        paymentMethod: 'cash'
      });
    expect(cashOrderRes.statusCode).toBe(201);

    const upiOrderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantity: 1 }],
        paymentMethod: 'upi'
      });
    expect(upiOrderRes.statusCode).toBe(201);

    const cardOrderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantity: 1 }],
        paymentMethod: 'card'
      });
    expect(cardOrderRes.statusCode).toBe(201);

    // Historical credit balance & CreditTransaction records are completely intact
    const userAfter = await User.findById(customer._id);
    expect(userAfter.creditBalance).toBe(1200);
    const txAfter = await CreditTransaction.find({ user: customer._id });
    expect(txAfter.length).toBe(1);

    // Unlock MUST reject missing, short (<3 chars), or overlong (>500 chars) reason
    for (const badReason of ['', '   ', 'ok', 'x'.repeat(501)]) {
      const badUnlock = await request(app)
        .post(`/api/khata/${customer._id}/unlock`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: badReason });
      expect(badUnlock.statusCode).toBe(400);
      expect(badUnlock.body.message).toMatch(/3 to 500 characters/i);
    }

    const stillLocked = await User.findById(customer._id);
    expect(stillLocked.khataLocked).toBe(true);

    // Admin unlocks Khata with valid reason -> credit orders work again
    const unlockRes = await request(app)
      .post(`/api/khata/${customer._id}/unlock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Partial settlement received' });
    expect(unlockRes.statusCode).toBe(200);
    expect(unlockRes.body.data.customer.khataLocked).toBe(false);

    const creditOrderAfterUnlock = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ product: product._id, quantity: 1 }],
        paymentMethod: 'credit'
      });
    expect(creditOrderAfterUnlock.statusCode).toBe(201);

    // Full Khata history endpoint returns both transactions and lock/unlock audit entries
    const historyRes = await request(app)
      .get(`/api/khata/${customer._id}/history`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(historyRes.statusCode).toBe(200);
    expect(historyRes.body.data.lockHistory.length).toBe(2);
    expect(historyRes.body.data.lockHistory[0].reason).toBe('Partial settlement received');
    expect(historyRes.body.data.transactions.length).toBeGreaterThanOrEqual(2);
  });

  test('audit log routes are read-only and reject tampering or customer access', async () => {
    const custAudit = await request(app)
      .get('/api/audit')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(custAudit.statusCode).toBe(403);

    const delAudit = await request(app)
      .delete('/api/audit/000000000000000000000001')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delAudit.statusCode).toBe(404);
  });
});
