const request = require('supertest');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Delivery = require('../models/Delivery');

describe('Integration Tests: Login & Main User Flows (Item 30)', () => {
  let adminToken;
  let workerUser;
  let product;

  beforeEach(async () => {
    await User.create({
      name: 'Flow Admin',
      mobile: '9100000001',
      email: 'flowadmin@ganeshtrades.com',
      password: 'AdminFlow@123',
      role: 'admin'
    });

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ mobile: '9100000001', password: 'AdminFlow@123' });
    expect(adminLogin.statusCode).toBe(200);
    adminToken = adminLogin.body.token;

    workerUser = await User.create({
      name: 'Flow Worker',
      mobile: '9100000002',
      password: 'WorkerFlow@123',
      role: 'staff',
      isActive: true
    });

    product = await Product.create({
      name: 'Integration Basmati Rice',
      category: 'rice_grains',
      price: 120,
      wholesalePrice: 95,
      stock: 100,
      unit: 'kg',
      status: 'active'
    });
  });

  it('Flow 1: Customer Registration -> Login -> Token Refresh -> Catalog -> Idempotent Order -> Gateway Payment -> Review', async () => {
    process.env.ALLOW_SIMULATED_PAYMENTS = 'true';

    // 1. Register customer
    const regRes = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Flow Customer',
        mobile: '9876540011',
        password: 'CustFlow@123',
        customerType: 'public',
        address: {
          street: '10 Market Road',
          city: 'Pune',
          lat: 18.557473097373734,
          lng: 73.92156518195121
        }
      });
    expect(regRes.statusCode).toBe(201);
    expect(regRes.body.user.role).toBe('customer');

    // 2. Login with cookie agent & rotate refresh session
    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ mobile: '9876540011', password: 'CustFlow@123' });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringContaining('gt_refresh=')])
    );

    const refreshRes = await agent.post('/api/auth/refresh');
    expect(refreshRes.statusCode).toBe(200);
    const customerToken = refreshRes.body.token;
    expect(customerToken).toBeTruthy();

    // 3. Browse catalog (public customer must NOT receive wholesalePrice)
    const catalogRes = await request(app)
      .get('/api/products')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(catalogRes.statusCode).toBe(200);
    const listedProduct = catalogRes.body.data.find((p) => p._id === String(product._id));
    expect(listedProduct).toBeDefined();
    expect(listedProduct.price).toBe(120);
    expect(listedProduct.wholesalePrice).toBeUndefined();

    // 4. Create idempotent UPI order
    const orderPayload = {
      items: [{ product: product._id, quantity: 3 }],
      paymentMethod: 'upi'
    };
    const orderRes1 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'flow_order_001')
      .send(orderPayload);
    expect(orderRes1.statusCode).toBe(201);
    const orderId = orderRes1.body.data._id;
    expect(orderRes1.body.data.finalAmount).toBe(360);

    // Retry with same idempotency key does NOT create duplicate order
    const orderRes2 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'flow_order_001')
      .send(orderPayload);
    expect(orderRes2.statusCode).toBe(201);
    expect(orderRes2.body.data._id).toBe(orderId);
    expect(await Order.countDocuments()).toBe(1);

    // 5. Create payment gateway order & verify payment
    const gwCreate = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'flow_pay_create_001')
      .send({ orderId, paymentMode: 'upi' });
    expect(gwCreate.statusCode).toBe(200);

    const gwVerify = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'flow_pay_verify_001')
      .send({
        gatewayOrderId: gwCreate.body.data.gatewayOrderId,
        gatewayPaymentId: 'pay_flow_001',
        gatewaySignature: 'sig_flow_001'
      });
    expect(gwVerify.statusCode).toBe(200);

    const orderAfterPay = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(orderAfterPay.statusCode).toBe(200);
    expect(orderAfterPay.body.data.paymentStatus).toBe('paid');

    // 6. Admin assigns delivery & completes it so customer can leave a verified review
    const assignDel = await request(app)
      .post('/api/deliveries')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        orderId,
        deliveryPersonName: workerUser.name,
        deliveryPersonMobile: workerUser.mobile,
        notes: 'Deliver at main gate'
      });
    expect(assignDel.statusCode).toBe(201);
    const deliveryId = assignDel.body.data._id;

    const completeDel = await request(app)
      .put(`/api/deliveries/${deliveryId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'delivered', note: 'Handed over safely' });
    expect(completeDel.statusCode).toBe(200);

    const reviewRes = await request(app)
      .post('/api/reviews')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ product: product._id, rating: 5, comment: 'Excellent rice quality!' });
    expect(reviewRes.statusCode).toBe(201);
    expect(reviewRes.body.data.rating).toBe(5);
  });

  it('Flow 2: Wholesale Credit Order -> Admin Settlement -> Khata Lock/Unlock -> Password Change', async () => {
    const wholesaleUser = await User.create({
      name: 'Flow Wholesale Buyer',
      mobile: '9876540022',
      password: 'WholeFlow@123',
      role: 'customer',
      customerType: 'hotel',
      creditLimit: 5000,
      address: {
        street: '20 Wholesale Chowk',
        city: 'Pune',
        lat: 18.557473097373734,
        lng: 73.92156518195121
      }
    });

    const wLogin = await request(app)
      .post('/api/auth/login')
      .send({ mobile: '9876540022', password: 'WholeFlow@123' });
    expect(wLogin.statusCode).toBe(200);
    const wholesaleToken = wLogin.body.token;

    // Wholesale user receives wholesalePrice in catalog
    const wCatalog = await request(app)
      .get('/api/products')
      .set('Authorization', `Bearer ${wholesaleToken}`);
    expect(wCatalog.statusCode).toBe(200);
    const wItem = wCatalog.body.data.find((p) => p._id === String(product._id));
    expect(wItem.wholesalePrice).toBe(95);

    // Wholesale credit order uses wholesale price (10 * 95 = 950)
    const creditOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${wholesaleToken}`)
      .send({ items: [{ product: product._id, quantity: 10 }], paymentMethod: 'credit' });
    expect(creditOrder.statusCode).toBe(201);
    expect(creditOrder.body.data.finalAmount).toBe(950);

    // Admin settles 450 of the credit balance
    const settleRes = await request(app)
      .post('/api/payments/settlement')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: wholesaleUser._id, amount: 450, paymentMethod: 'bank_transfer' });
    expect(settleRes.statusCode).toBe(201);

    const refreshedBuyer = await User.findById(wholesaleUser._id);
    expect(refreshedBuyer.creditBalance).toBe(500);

    // Admin locks Khata -> new credit order must be blocked
    const lockRes = await request(app)
      .post(`/api/khata/${wholesaleUser._id}/lock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Awaiting settlement' });
    expect(lockRes.statusCode).toBe(200);

    const blockedCredit = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${wholesaleToken}`)
      .send({ items: [{ product: product._id, quantity: 2 }], paymentMethod: 'credit' });
    expect(blockedCredit.statusCode).toBe(403);

    // Unlock Khata & change password
    const unlockRes = await request(app)
      .post(`/api/khata/${wholesaleUser._id}/unlock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Cleared' });
    expect(unlockRes.statusCode).toBe(200);

    const pwRes = await request(app)
      .put('/api/auth/password')
      .set('Authorization', `Bearer ${wholesaleToken}`)
      .send({ currentPassword: 'WholeFlow@123', newPassword: 'WholeFlow@456' });
    expect(pwRes.statusCode).toBe(200);

    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ mobile: '9876540022', password: 'WholeFlow@123' });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ mobile: '9876540022', password: 'WholeFlow@456' });
    expect(newLogin.statusCode).toBe(200);

    expect(await Delivery.countDocuments()).toBe(0);
  });
});
