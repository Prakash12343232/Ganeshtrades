const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../server');
const User = require('../models/User');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Review = require('../models/Review');
const { generateTestToken } = require('./setup');

describe('Security Hardening Verification', () => {
  describe('14. Argon2id password hashing and legacy bcrypt migration', () => {
    it('hashes new user passwords with Argon2id OWASP parameters', async () => {
      const user = await User.create({
        name: 'Argon User',
        mobile: '9800000001',
        password: 'StrongPassword@1'
      });

      const stored = await User.findById(user._id).select('+password');
      expect(stored.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(await stored.comparePassword('StrongPassword@1')).toBe(true);
      expect(await stored.comparePassword('WrongPassword@1')).toBe(false);
    });

    it('verifies legacy bcrypt users on login and transparently upgrades them to Argon2id', async () => {
      const legacyPlain = 'LegacyPass@123';
      const legacyHash = await bcrypt.hash(legacyPlain, 8);
      expect(legacyHash).toMatch(/^\$2[aby]\$/);

      const insertResult = await User.collection.insertOne({
        name: 'Legacy User',
        mobile: '9800000002',
        password: legacyHash,
        role: 'customer',
        customerType: 'public',
        isActive: true,
        isVerified: true,
        creditLimit: 0,
        creditBalance: 0,
        loginAttempts: 0,
        createdAt: new Date(),
        updatedAt: new Date()
      });

      // Wrong password must fail without upgrading
      const badLogin = await request(app)
        .post('/api/auth/login')
        .send({ mobile: '9800000002', password: 'WrongLegacyPassword' });
      expect(badLogin.statusCode).toBe(401);

      const stillLegacy = await User.findById(insertResult.insertedId).select('+password');
      expect(stillLegacy.password).toBe(legacyHash);

      // Valid login verifies bcrypt and upgrades stored hash to Argon2id
      const okLogin = await request(app)
        .post('/api/auth/login')
        .send({ mobile: '9800000002', password: legacyPlain });
      expect(okLogin.statusCode).toBe(200);
      expect(okLogin.body.token).toBeDefined();

      const upgraded = await User.findById(insertResult.insertedId).select('+password');
      expect(upgraded.password).toMatch(/^\$argon2id\$/);

      // Subsequent login works directly against Argon2id hash
      const secondLogin = await request(app)
        .post('/api/auth/login')
        .send({ mobile: '9800000002', password: legacyPlain });
      expect(secondLogin.statusCode).toBe(200);
    });
  });

  describe('16. Server-side Role-Based Access Control (RBAC)', () => {
    it('blocks staff from viewing, rescheduling, cancelling, or invoicing another customer order and payments', async () => {
      const [customer, staff, product] = await Promise.all([
        User.create({ name: 'Cust One', mobile: '9800000010', password: 'Password@123', role: 'customer' }),
        User.create({ name: 'Staff One', mobile: '9800000011', password: 'Password@123', role: 'staff' }),
        Product.create({ name: 'RBAC Rice', category: 'rice_grains', price: 100, unit: 'kg', stock: 20 })
      ]);

      const order = await Order.create({
        user: customer._id,
        items: [{ product: product._id, name: product.name, quantity: 1, price: 100, total: 100 }],
        totalAmount: 100,
        finalAmount: 100,
        deliveryType: 'instant',
        orderStatus: 'pending'
      });

      const staffToken = generateTestToken(staff._id);

      const listOther = await request(app)
        .get(`/api/orders?userId=${customer._id}`)
        .set('Authorization', `Bearer ${staffToken}`);
      expect(listOther.statusCode).toBe(403);

      const getOther = await request(app)
        .get(`/api/orders/${order._id}`)
        .set('Authorization', `Bearer ${staffToken}`);
      expect(getOther.statusCode).toBe(403);

      const cancelOther = await request(app)
        .put(`/api/orders/${order._id}/cancel`)
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ reason: 'unauthorized' });
      expect(cancelOther.statusCode).toBe(403);

      const rescheduleOther = await request(app)
        .put(`/api/orders/${order._id}/reschedule`)
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ timeSlot: 'morning', scheduledDate: new Date().toISOString() });
      expect(rescheduleOther.statusCode).toBe(403);

      const invoiceOther = await request(app)
        .get(`/api/orders/${order._id}/invoice`)
        .set('Authorization', `Bearer ${staffToken}`);
      expect(invoiceOther.statusCode).toBe(403);

      const paymentsOther = await request(app)
        .get(`/api/payments?userId=${customer._id}`)
        .set('Authorization', `Bearer ${staffToken}`);
      expect(paymentsOther.statusCode).toBe(403);
    });

    it('prevents managers from modifying another manager account', async () => {
      const [managerA, managerB] = await Promise.all([
        User.create({ name: 'Manager A', mobile: '9800000012', password: 'Password@123', role: 'manager' }),
        User.create({ name: 'Manager B', mobile: '9800000013', password: 'Password@123', role: 'manager' })
      ]);

      const tokenA = generateTestToken(managerA._id);
      const res = await request(app)
        .put(`/api/users/${managerB._id}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ name: 'Tampered Name' });
      expect(res.statusCode).toBe(403);
    });

    it('rejects duplicate helpful votes on reviews with 409', async () => {
      const [author, voter, product] = await Promise.all([
        User.create({ name: 'Author', mobile: '9800000014', password: 'Password@123' }),
        User.create({ name: 'Voter', mobile: '9800000015', password: 'Password@123' }),
        Product.create({ name: 'Vote Oil', category: 'oil_ghee', price: 150, unit: 'l', stock: 10 })
      ]);

      const review = await Review.create({
        product: product._id,
        user: author._id,
        rating: 5,
        comment: 'Great oil'
      });

      const voterToken = generateTestToken(voter._id);
      const firstVote = await request(app)
        .put(`/api/reviews/${review._id}/helpful`)
        .set('Authorization', `Bearer ${voterToken}`);
      expect(firstVote.statusCode).toBe(200);
      expect(firstVote.body.data.helpfulCount).toBe(1);

      const secondVote = await request(app)
        .put(`/api/reviews/${review._id}/helpful`)
        .set('Authorization', `Bearer ${voterToken}`);
      expect(secondVote.statusCode).toBe(409);
    });
  });

  describe('17. Query parameter and ObjectId validation (anti-injection)', () => {
    it('rejects malformed ObjectIds, operator injection objects, invalid enums, and bad dates', async () => {
      const admin = await User.create({
        name: 'Admin Validator',
        mobile: '9800000020',
        password: 'Password@123',
        role: 'admin'
      });
      const adminToken = generateTestToken(admin._id);

      const badProductStock = await request(app)
        .put('/api/products/not-an-object-id/stock')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ stock: 5 });
      expect(badProductStock.statusCode).toBe(400);

      const injectedCategory = await request(app).get('/api/products?category[$ne]=rice_grains');
      expect(injectedCategory.statusCode).toBe(400);

      const badOrderId = await request(app)
        .get('/api/orders/invalid-order-id')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badOrderId.statusCode).toBe(400);

      const badOrderEnum = await request(app)
        .get('/api/orders?status=malicious_enum')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badOrderEnum.statusCode).toBe(400);

      const badExpenseDate = await request(app)
        .get('/api/expenses?startDate=not-a-date')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badExpenseDate.statusCode).toBe(400);

      const badUserId = await request(app)
        .get('/api/users/bad-user-id')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badUserId.statusCode).toBe(400);
    });
  });

  describe('19. Cookie HttpOnly, Secure, and SameSite flags', () => {
    it('issues gt_refresh with HttpOnly + SameSite over HTTP and Secure under HTTPS, and clears consistently', async () => {
      await User.create({
        name: 'Cookie User',
        mobile: '9800000030',
        password: 'Password@123'
      });

      const httpLogin = await request(app)
        .post('/api/auth/login')
        .send({ mobile: '9800000030', password: 'Password@123' });
      expect(httpLogin.statusCode).toBe(200);
      const httpCookie = (httpLogin.headers['set-cookie'] || []).find((c) => c.startsWith('gt_refresh='));
      expect(httpCookie).toBeDefined();
      expect(httpCookie).toContain('HttpOnly');
      expect(httpCookie).toContain('SameSite=Lax');
      expect(httpCookie).toContain('Path=/api/auth');

      const httpsLogin = await request(app)
        .post('/api/auth/login')
        .set('x-forwarded-proto', 'https')
        .send({ mobile: '9800000030', password: 'Password@123' });
      expect(httpsLogin.statusCode).toBe(200);
      const httpsCookie = (httpsLogin.headers['set-cookie'] || []).find((c) => c.startsWith('gt_refresh='));
      expect(httpsCookie).toBeDefined();
      expect(httpsCookie).toContain('HttpOnly');
      expect(httpsCookie).toContain('Secure');
      expect(httpsCookie).toContain('SameSite=Lax');
      expect(httpsCookie).toContain('Path=/api/auth');

      const pwChange = await request(app)
        .put('/api/auth/password')
        .set('Authorization', `Bearer ${httpsLogin.body.token}`)
        .set('x-forwarded-proto', 'https')
        .send({ currentPassword: 'Password@123', newPassword: 'NewCookiePass@1' });
      expect(pwChange.statusCode).toBe(200);
      const clearedCookie = (pwChange.headers['set-cookie'] || []).find((c) => c.startsWith('gt_refresh='));
      expect(clearedCookie).toBeDefined();
      expect(clearedCookie).toContain('HttpOnly');
      expect(clearedCookie).toContain('Secure');
      expect(clearedCookie).toContain('SameSite=Lax');
      expect(clearedCookie).toContain('Path=/api/auth');
    });
  });

  describe('18. Rate limiting on expensive endpoints and auth endpoints', () => {
    it('enforces reportExportLimiter (429) when x-test-rate-limit is enabled', async () => {
      const admin = await User.create({
        name: 'Rate Admin',
        mobile: '9800000040',
        password: 'Password@123',
        role: 'admin'
      });
      const adminToken = generateTestToken(admin._id);

      let lastResponse;
      for (let i = 0; i < 21; i++) {
        lastResponse = await request(app)
          .get('/api/reports/sales')
          .set('Authorization', `Bearer ${adminToken}`)
          .set('x-test-rate-limit', '1');
      }

      expect(lastResponse.statusCode).toBe(429);
      expect(lastResponse.body.success).toBe(false);
    });

    it('enforces authLimiter (429) on repeated login attempts', async () => {
      let lastResponse;
      for (let i = 0; i < 22; i++) {
        lastResponse = await request(app)
          .post('/api/auth/login')
          .send({ mobile: '9800000099', password: 'WrongPassword@1' });
        if (lastResponse.statusCode === 429) break;
      }

      expect(lastResponse.statusCode).toBe(429);
      expect(lastResponse.body.success).toBe(false);
      expect(lastResponse.headers['ratelimit-limit']).toBeDefined();
    });
  });
});
