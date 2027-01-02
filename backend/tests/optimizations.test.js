const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const sharp = require('sharp');
const mongoose = require('mongoose');
const request = require('supertest');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Supplier = require('../models/Supplier');
const PurchaseOrder = require('../models/PurchaseOrder');
const Backup = require('../models/Backup');
const ProductRequest = require('../models/ProductRequest');
const Notification = require('../models/Notification');
const GrahakTestRun = require('../models/GrahakTestRun');
const { generateTestToken } = require('./setup');
const { getOrSetCache, invalidateCache, getCache } = require('../utils/cache');
const { uploadProductImage, deleteProductImage } = require('../services/storageService');
const { commitProducts, commitCustomers, commitInventory } = require('../services/bulkImportService');

function rawHttpGet(server, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

describe('Performance Optimizations & Architecture Suite', () => {
  describe('1. Caching & Security Isolation', () => {
    it('caches values with TTL expiry and supports namespace invalidation', async () => {
      let calls = 0;
      const fetcher = async () => {
        calls += 1;
        return { count: calls };
      };

      const first = await getOrSetCache('unit', 'k1', 10, fetcher);
      const second = await getOrSetCache('unit', 'k1', 10, fetcher);
      expect(first.hit).toBe(false);
      expect(second.hit).toBe(true);
      expect(second.value).toEqual({ count: 1 });
      expect(calls).toBe(1);

      await invalidateCache('unit');
      const third = await getOrSetCache('unit', 'k1', 10, fetcher);
      expect(third.hit).toBe(false);
      expect(third.value).toEqual({ count: 2 });

      // Expiry check (minimum TTL is 1s)
      await getOrSetCache('unit', 'short', 1, async () => ({ ok: true }));
      await new Promise((r) => setTimeout(r, 1100));
      const expired = await getCache('unit', 'short');
      expect(expired).toBeUndefined();
    });

    it('shares product catalog cache safely without leaking wholesalePrice to public users', async () => {
      await Product.create({
        name: 'Cache Rice',
        category: 'rice_grains',
        price: 120,
        wholesalePrice: 95,
        stock: 20,
        status: 'active'
      });

      const hotelUser = await User.create({
        name: 'Hotel User',
        mobile: '9111111111',
        password: 'password123',
        role: 'customer',
        customerType: 'hotel'
      });
      const hotelToken = generateTestToken(hotelUser._id);

      // Hotel user populates cache first
      const hotelRes = await request(app)
        .get('/api/products')
        .set('Authorization', `Bearer ${hotelToken}`);
      expect(hotelRes.statusCode).toBe(200);
      expect(hotelRes.body.data[0].wholesalePrice).toBe(95);

      // Public / unauthenticated user reads from cache and must NOT see wholesalePrice
      const publicRes = await request(app).get('/api/products');
      expect(publicRes.statusCode).toBe(200);
      expect(publicRes.body.data[0].name).toBe('Cache Rice');
      expect(publicRes.body.data[0].wholesalePrice).toBeUndefined();
    });

    it('invalidates product, dashboard, and settings caches on mutation', async () => {
      const admin = await User.create({
        name: 'Admin User',
        mobile: '9222222222',
        password: 'password123',
        role: 'admin'
      });
      const adminToken = generateTestToken(admin._id);

      // Warm caches
      const listBefore = await request(app).get('/api/products');
      expect(listBefore.body.data).toHaveLength(0);

      const statsBefore = await request(app)
        .get('/api/dashboard/stats')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(statsBefore.body.data.totalProducts).toBe(0);

      const settingsBefore = await request(app).get('/api/settings');
      expect(settingsBefore.statusCode).toBe(200);

      // Create product -> invalidates products & dashboard
      const createRes = await request(app)
        .post('/api/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'New Rice', category: 'rice_grains', price: 48, stock: 25 });
      expect(createRes.statusCode).toBe(201);

      const listAfter = await request(app).get('/api/products');
      expect(listAfter.body.data).toHaveLength(1);

      const statsAfter = await request(app)
        .get('/api/dashboard/stats')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(statsAfter.body.data.totalProducts).toBe(1);

      // Update settings -> invalidates settings cache
      await request(app)
        .put('/api/settings')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ shopName: 'Ganesh Trades Updated' });
      const settingsAfter = await request(app).get('/api/settings');
      expect(settingsAfter.body.data.shopName).toBe('Ganesh Trades Updated');
    });
  });

  describe('2. Brotli & Gzip Response Compression', () => {
    it('compresses large JSON responses with Brotli when Accept-Encoding includes br', async () => {
      const items = Array.from({ length: 15 }, (_, i) => ({
        name: `Bulk Product ${i} With Extra Description Padding`,
        category: 'rice_grains',
        price: 100 + i,
        stock: 30,
        status: 'active',
        description: 'A detailed description string to ensure payload exceeds 1024 byte threshold for brotli compression.'
      }));
      await Product.insertMany(items);

      const server = app.listen(0);
      try {
        const res = await rawHttpGet(server, '/api/products?limit=20', {
          'Accept-Encoding': 'br, gzip, deflate'
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('br');
        expect(res.headers.vary).toMatch(/Accept-Encoding/i);

        const decompressed = JSON.parse(zlib.brotliDecompressSync(res.body).toString('utf8'));
        expect(decompressed.success).toBe(true);
        expect(decompressed.data).toHaveLength(15);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it('falls back to gzip when br is not advertised, and skips compression below 1KB', async () => {
      const items = Array.from({ length: 15 }, (_, i) => ({
        name: `Gzip Product ${i}`,
        category: 'rice_grains',
        price: 90 + i,
        stock: 20,
        status: 'active',
        description: 'Payload padding for gzip fallback verification across more than one kilobyte of JSON text.'
      }));
      await Product.insertMany(items);

      const server = app.listen(0);
      try {
        const gzipRes = await rawHttpGet(server, '/api/products?limit=20', {
          'Accept-Encoding': 'gzip'
        });
        expect(gzipRes.statusCode).toBe(200);
        expect(gzipRes.headers['content-encoding']).toBe('gzip');
        const decompressed = JSON.parse(zlib.gunzipSync(gzipRes.body).toString('utf8'));
        expect(decompressed.data).toHaveLength(15);

        const smallRes = await rawHttpGet(server, '/api/health/live', {
          'Accept-Encoding': 'br'
        });
        expect(smallRes.statusCode).toBe(200);
        expect(smallRes.body.length).toBeLessThan(1024);
        expect(smallRes.headers['content-encoding']).toBeUndefined();
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  describe('3. WebP Conversion with Original Preservation', () => {
    it('stores both WebP and original image buffers in GridFS statelessly and cleans up optional local cache', async () => {
      const pngBuffer = await sharp({
        create: { width: 24, height: 24, channels: 3, background: { r: 30, g: 180, b: 90 } }
      }).png().toBuffer();

      const meta = await uploadProductImage(pngBuffer, 'test-item.png');
      expect(meta.mimeType).toBe('image/webp');
      expect(meta.url).toMatch(/^\/api\/media\//);
      expect(meta.fileId).toBeTruthy();

      expect(meta.originalMimeType).toBe('image/png');
      expect(meta.originalUrl).toMatch(/^\/api\/media\//);
      expect(meta.originalFileId).toBeTruthy();
      expect(meta.originalSize).toBe(pngBuffer.length);

      const uploadsDir = path.join(__dirname, '../uploads');
      // Stateless servers should not write local upload caches unless KEEP_LOCAL_UPLOAD_CACHE === 'true'
      expect(fs.existsSync(path.join(uploadsDir, meta.filename))).toBe(false);
      expect(fs.existsSync(path.join(uploadsDir, meta.originalFilename))).toBe(false);

      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'product_photos' });
      const webpFilesBefore = await bucket.find({ _id: new mongoose.Types.ObjectId(meta.fileId) }).toArray();
      const origFilesBefore = await bucket.find({ _id: new mongoose.Types.ObjectId(meta.originalFileId) }).toArray();
      expect(webpFilesBefore).toHaveLength(1);
      expect(origFilesBefore).toHaveLength(1);

      await deleteProductImage(meta);

      const webpFilesAfter = await bucket.find({ _id: new mongoose.Types.ObjectId(meta.fileId) }).toArray();
      const origFilesAfter = await bucket.find({ _id: new mongoose.Types.ObjectId(meta.originalFileId) }).toArray();
      expect(webpFilesAfter).toHaveLength(0);
      expect(origFilesAfter).toHaveLength(0);

      // When opted into local cache mirroring, verify both files are written and removed cleanly
      const prevCacheEnv = process.env.KEEP_LOCAL_UPLOAD_CACHE;
      process.env.KEEP_LOCAL_UPLOAD_CACHE = 'true';
      try {
        const cachedMeta = await uploadProductImage(pngBuffer, 'test-cached.png');
        expect(fs.existsSync(path.join(uploadsDir, cachedMeta.filename))).toBe(true);
        expect(fs.existsSync(path.join(uploadsDir, cachedMeta.originalFilename))).toBe(true);
        await deleteProductImage(cachedMeta);
        expect(fs.existsSync(path.join(uploadsDir, cachedMeta.filename))).toBe(false);
        expect(fs.existsSync(path.join(uploadsDir, cachedMeta.originalFilename))).toBe(false);
      } finally {
        if (prevCacheEnv === undefined) {
          delete process.env.KEEP_LOCAL_UPLOAD_CACHE;
        } else {
          process.env.KEEP_LOCAL_UPLOAD_CACHE = prevCacheEnv;
        }
      }
    });
  });

  describe('4. Pagination on List Endpoints', () => {
    it('paginates low-stock, auto-reorder, suppliers, POs, pending payments, backups, and grahak runs', async () => {
      const admin = await User.create({
        name: 'Pagination Admin',
        mobile: '9333333333',
        password: 'password123',
        role: 'admin'
      });
      const adminToken = generateTestToken(admin._id);

      const products = await Product.insertMany([
        { name: 'Low A', category: 'snacks', price: 10, stock: 1, minStock: 10, status: 'active' },
        { name: 'Low B', category: 'snacks', price: 20, stock: 2, minStock: 10, status: 'active' },
        { name: 'Low C', category: 'snacks', price: 30, stock: 3, minStock: 10, status: 'active' }
      ]);

      const [s1, s2] = await Supplier.insertMany([
        { name: 'Supplier 1', mobile: '9800000001' },
        { name: 'Supplier 2', mobile: '9800000002' }
      ]);

      await PurchaseOrder.create([
        {
          supplier: s1._id,
          items: [{ product: products[0]._id, name: products[0].name, quantity: 5, unitPrice: 10, total: 50 }],
          totalAmount: 50,
          createdBy: admin._id
        },
        {
          supplier: s2._id,
          items: [{ product: products[1]._id, name: products[1].name, quantity: 5, unitPrice: 20, total: 100 }],
          totalAmount: 100,
          createdBy: admin._id
        }
      ]);

      await User.insertMany([
        { name: 'Debt 1', mobile: '9444444441', password: 'password123', pendingAmount: 100 },
        { name: 'Debt 2', mobile: '9444444442', password: 'password123', pendingAmount: 200 }
      ]);

      await Backup.insertMany([
        { filename: 'b1.json', size: 10, status: 'completed', type: 'manual' },
        { filename: 'b2.json', size: 20, status: 'completed', type: 'manual' }
      ]);

      await GrahakTestRun.insertMany([
        { runId: 'GRH-TEST-1', targetUrl: 'http://localhost:5173', createdBy: admin._id, createdByName: admin.name },
        { runId: 'GRH-TEST-2', targetUrl: 'http://localhost:5173', createdBy: admin._id, createdByName: admin.name }
      ]);

      const lowStockRes = await request(app)
        .get('/api/products/low-stock?page=2&limit=2')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(lowStockRes.statusCode).toBe(200);
      expect(lowStockRes.body.data).toHaveLength(1);
      expect(lowStockRes.body.pagination).toEqual({ total: 3, page: 2, pages: 2 });

      const autoReorderRes = await request(app)
        .get('/api/dashboard/auto-reorder?page=1&limit=2')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(autoReorderRes.statusCode).toBe(200);
      expect(autoReorderRes.body.data).toHaveLength(2);
      expect(autoReorderRes.body.pagination).toEqual({ total: 3, page: 1, pages: 2 });

      const supRes = await request(app)
        .get('/api/suppliers?page=2&limit=1')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(supRes.statusCode).toBe(200);
      expect(supRes.body.data).toHaveLength(1);
      expect(supRes.body.pagination).toEqual({ total: 2, page: 2, pages: 2 });

      const poRes = await request(app)
        .get('/api/suppliers/po?page=1&limit=1')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(poRes.statusCode).toBe(200);
      expect(poRes.body.data).toHaveLength(1);
      expect(poRes.body.pagination).toEqual({ total: 2, page: 1, pages: 2 });

      const pendRes = await request(app)
        .get('/api/payments/pending?page=2&limit=1')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(pendRes.statusCode).toBe(200);
      expect(pendRes.body.data).toHaveLength(1);
      expect(pendRes.body.pagination).toEqual({ total: 2, page: 2, pages: 2 });

      const backupRes = await request(app)
        .get('/api/backups?page=1&limit=1')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(backupRes.statusCode).toBe(200);
      expect(backupRes.body.data).toHaveLength(1);
      expect(backupRes.body.pagination).toEqual({ total: 2, page: 1, pages: 2 });

      const grahakRes = await request(app)
        .get('/api/grahak/runs?page=2&limit=1')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(grahakRes.statusCode).toBe(200);
      expect(grahakRes.body.data).toHaveLength(1);
      expect(grahakRes.body.pagination).toEqual({ total: 2, page: 2, pages: 2 });
    });
  });

  describe('5. Batched Operations (N+1 Query Fixes)', () => {
    it('commits bulk products, customers (single password hash), and inventory updates with correct status', async () => {
      const admin = await User.create({
        name: 'Import Admin',
        mobile: '9555555555',
        password: 'password123',
        role: 'admin'
      });

      const prodCommit = await commitProducts(
        [
          {
            rowNumber: 1,
            status: 'valid',
            isDuplicate: false,
            data: { name: 'Zero Stock Item', category: 'snacks', unit: 'packet', price: 25, stock: 0, minStock: 5 }
          },
          {
            rowNumber: 2,
            status: 'valid',
            isDuplicate: false,
            data: { name: 'Active Import Item', category: 'snacks', unit: 'packet', price: 50, stock: 12, minStock: 5 }
          }
        ],
        { duplicateAction: 'skip', userId: admin._id }
      );
      expect(prodCommit.createdCount).toBe(2);

      const zeroDoc = await Product.findOne({ name: 'Zero Stock Item' });
      const activeDoc = await Product.findOne({ name: 'Active Import Item' });
      expect(zeroDoc.status).toBe('out_of_stock');
      expect(activeDoc.status).toBe('active');

      // Restock Zero Stock Item via commitInventory -> should flip to 'active'
      const invCommit = await commitInventory(
        [
          { rowNumber: 1, status: 'valid', productId: zeroDoc._id, newStock: 10 },
          { rowNumber: 2, status: 'valid', productId: activeDoc._id, newStock: 0 }
        ],
        { userId: admin._id }
      );
      expect(invCommit.updatedCount).toBe(2);
      const restockedZero = await Product.findById(zeroDoc._id);
      const emptiedActive = await Product.findById(activeDoc._id);
      expect(restockedZero.status).toBe('active');
      expect(emptiedActive.status).toBe('out_of_stock');

      // Commit customers -> verify password hashed once and verifies cleanly
      const custCommit = await commitCustomers(
        [
          {
            rowNumber: 1,
            status: 'valid',
            isDuplicate: false,
            data: { name: 'Batch Cust 1', mobile: '9666666661', customerType: 'public', creditLimit: 0 }
          },
          {
            rowNumber: 2,
            status: 'valid',
            isDuplicate: false,
            data: { name: 'Batch Cust 2', mobile: '9666666662', customerType: 'hotel', creditLimit: 5000 }
          }
        ],
        { duplicateAction: 'skip', userId: admin._id }
      );
      expect(custCommit.createdCount).toBe(2);
      const createdUser = await User.findOne({ mobile: '9666666661' }).select('+password');
      expect(createdUser).toBeTruthy();
      expect(createdUser.password).toMatch(/^\$argon2id\$/);
      expect(await createdUser.comparePassword('GaneshCustomer@123')).toBe(true);
    });

    it('approves grouped product requests in batch and creates notifications for each customer', async () => {
      const [admin, c1, c2] = await User.insertMany([
        { name: 'Req Admin', mobile: '9777777770', password: 'password123', role: 'admin' },
        { name: 'Cust One', mobile: '9777777771', password: 'password123', role: 'customer' },
        { name: 'Cust Two', mobile: '9777777772', password: 'password123', role: 'customer' }
      ]);
      const adminToken = generateTestToken(admin._id);
      const key = ProductRequest.normalizeKey({ productName: 'Organo Honey', brand: 'Pure', packSize: '500g' });

      const [r1] = await ProductRequest.insertMany([
        { user: c1._id, productName: 'Organo Honey', brand: 'Pure', packSize: '500g', normalizedKey: key, quantityRequested: 2 },
        { user: c2._id, productName: 'Organo Honey', brand: 'Pure', packSize: '500g', normalizedKey: key, quantityRequested: 3 }
      ]);

      const res = await request(app)
        .post(`/api/product-requests/${r1._id}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ approveGroup: true, availabilityText: 'Next Tuesday' });

      expect(res.statusCode).toBe(200);
      expect(res.body.approvedCount).toBe(2);

      const updatedReqs = await ProductRequest.find({ normalizedKey: key });
      expect(updatedReqs.every((r) => r.status === 'approved')).toBe(true);

      const notes = await Notification.find({ recipient: { $in: [c1._id, c2._id] } });
      expect(notes).toHaveLength(2);
    });
  });
});
