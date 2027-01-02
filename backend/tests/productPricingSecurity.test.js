const request = require('supertest');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const { generateTestToken } = require('./setup');

const VALID_ADDRESS = {
  street: 'MG Road',
  city: 'Pune',
  lat: 18.557473097373734,
  lng: 73.92156518195121
};

describe('Product Pricing Security & Wholesale Billing', () => {
  let publicUser, hotelUser, pgUser, managerUser, adminUser;
  let publicToken, hotelToken, pgToken, managerToken, adminToken;
  let product;

  beforeEach(async () => {
    publicUser = await User.create({
      name: 'Public Buyer',
      mobile: '9100000001',
      password: 'password123',
      role: 'customer',
      customerType: 'public',
      address: VALID_ADDRESS
    });
    hotelUser = await User.create({
      name: 'Hotel Buyer',
      mobile: '9100000002',
      password: 'password123',
      role: 'customer',
      customerType: 'hotel',
      address: VALID_ADDRESS
    });
    pgUser = await User.create({
      name: 'PG Buyer',
      mobile: '9100000003',
      password: 'password123',
      role: 'customer',
      customerType: 'pg_hostel',
      address: VALID_ADDRESS
    });
    managerUser = await User.create({
      name: 'Shop Manager',
      mobile: '9100000004',
      password: 'password123',
      role: 'manager',
      customerType: 'public'
    });
    adminUser = await User.create({
      name: 'Shop Admin',
      mobile: '9100000005',
      password: 'password123',
      role: 'admin',
      customerType: 'public'
    });

    publicToken = generateTestToken(publicUser._id);
    hotelToken = generateTestToken(hotelUser._id);
    pgToken = generateTestToken(pgUser._id);
    managerToken = generateTestToken(managerUser._id);
    adminToken = generateTestToken(adminUser._id);

    product = await Product.create({
      name: 'Royal Basmati 25kg',
      category: 'rice_grains',
      price: 2200,
      wholesalePrice: 1850,
      unit: 'kg',
      stock: 40,
      isFeatured: true,
      status: 'active'
    });
  });

  describe('wholesalePrice masking on public product endpoints', () => {
    it('omits wholesalePrice for unauthenticated callers on list, featured, and detail', async () => {
      const listRes = await request(app).get('/api/products');
      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.data[0].wholesalePrice).toBeUndefined();
      expect(listRes.body.data[0].price).toBe(2200);

      const featuredRes = await request(app).get('/api/products/featured');
      expect(featuredRes.statusCode).toBe(200);
      expect(featuredRes.body.data[0].wholesalePrice).toBeUndefined();

      const detailRes = await request(app).get(`/api/products/${product._id}`);
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.body.data.wholesalePrice).toBeUndefined();
      expect(detailRes.body.data.price).toBe(2200);
    });

    it('omits wholesalePrice for authenticated public customers', async () => {
      const listRes = await request(app)
        .get('/api/products')
        .set('Authorization', `Bearer ${publicToken}`);
      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.data[0].wholesalePrice).toBeUndefined();

      const featuredRes = await request(app)
        .get('/api/products/featured')
        .set('Authorization', `Bearer ${publicToken}`);
      expect(featuredRes.statusCode).toBe(200);
      expect(featuredRes.body.data[0].wholesalePrice).toBeUndefined();

      const detailRes = await request(app)
        .get(`/api/products/${product._id}`)
        .set('Authorization', `Bearer ${publicToken}`);
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.body.data.wholesalePrice).toBeUndefined();
    });

    it('gracefully falls back to anonymous (masked) response for invalid Bearer tokens', async () => {
      const res = await request(app)
        .get(`/api/products/${product._id}`)
        .set('Authorization', 'Bearer invalid.jwt.token');
      expect(res.statusCode).toBe(200);
      expect(res.body.data.wholesalePrice).toBeUndefined();
      expect(res.body.data.price).toBe(2200);
    });

    it.each([
      ['hotel', () => hotelToken],
      ['pg_hostel', () => pgToken],
      ['manager', () => managerToken],
      ['admin', () => adminToken]
    ])('includes wholesalePrice for %s users on list, featured, and detail', async (_label, getToken) => {
      const token = getToken();

      const listRes = await request(app)
        .get('/api/products')
        .set('Authorization', `Bearer ${token}`);
      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.data[0].wholesalePrice).toBe(1850);

      const featuredRes = await request(app)
        .get('/api/products/featured')
        .set('Authorization', `Bearer ${token}`);
      expect(featuredRes.statusCode).toBe(200);
      expect(featuredRes.body.data[0].wholesalePrice).toBe(1850);

      const detailRes = await request(app)
        .get(`/api/products/${product._id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.body.data.wholesalePrice).toBe(1850);
    });
  });

  describe('authoritative server-side order pricing', () => {
    it('bills public customers at retail price even if client tampers price', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${publicToken}`)
        .send({
          items: [{ product: product._id, quantity: 2, price: 1 }],
          paymentMethod: 'cash',
          deliveryAddress: VALID_ADDRESS
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.items[0].price).toBe(2200);
      expect(res.body.data.totalAmount).toBe(4400);
    });

    it('bills hotel customers at wholesale price server-side', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${hotelToken}`)
        .send({
          items: [{ product: product._id, quantity: 2, price: 1 }],
          paymentMethod: 'cash',
          deliveryAddress: VALID_ADDRESS
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.items[0].price).toBe(1850);
      expect(res.body.data.totalAmount).toBe(3700);
    });

    it('bills pg_hostel customers at wholesale price server-side', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${pgToken}`)
        .send({
          items: [{ product: product._id, quantity: 3, price: 1 }],
          paymentMethod: 'cash',
          deliveryAddress: VALID_ADDRESS
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.items[0].price).toBe(1850);
      expect(res.body.data.totalAmount).toBe(5550);
    });
  });
});
