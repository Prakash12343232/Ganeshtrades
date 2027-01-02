const request = require('supertest');
const axios = require('axios');
const app = require('../server');
const User = require('../models/User');
const Product = require('../models/Product');
const Supplier = require('../models/Supplier');
const SupplierBill = require('../models/SupplierBill');
const PurchaseOrder = require('../models/PurchaseOrder');
const { generateTestToken } = require('./setup');
const { supportsTransactions } = require('../utils/transaction');

// Minimal valid PNG buffer (starts with PNG magic header)
const PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);

// Minimal valid PDF buffer (%PDF-1.4 magic header)
const PDF_BUFFER = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

// Minimal valid JPEG buffer (FF D8 FF magic header, >= 12 bytes)
const JPG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0xff, 0xd9
]);

// Minimal valid WebP buffer (RIFF....WEBP magic header, >= 12 bytes)
const WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  0x0e, 0x00, 0x00, 0x00
]);

describe('Phase 2 — AI Supplier Bill Scanner & Safe Inventory Commit', () => {
  let admin, manager, customer, adminToken, managerToken, customerToken, supplier, existingUnitProduct, existingLooseProduct;
  const origGemini = process.env.GEMINI_API_KEY;
  const origAutoSearch = process.env.PRODUCT_IMAGE_AUTO_SEARCH;

  beforeEach(async () => {
    delete process.env.GEMINI_API_KEY;
    process.env.PRODUCT_IMAGE_AUTO_SEARCH = 'false';

    admin = await User.create({ name: 'Admin', mobile: '9333333301', password: 'password123', role: 'admin' });
    manager = await User.create({ name: 'Manager', mobile: '9333333302', password: 'password123', role: 'manager' });
    customer = await User.create({ name: 'Cust', mobile: '9333333303', password: 'password123', role: 'customer' });

    adminToken = generateTestToken(admin._id);
    managerToken = generateTestToken(manager._id);
    customerToken = generateTestToken(customer._id);

    supplier = await Supplier.create({ name: 'Mahalaxmi Wholesale', mobile: '9888888801', balance: 1000 });

    existingUnitProduct = await Product.create({
      name: 'Fortune Mustard Oil 1L',
      brand: 'Fortune',
      category: 'oil_ghee',
      unit: 'l',
      price: 175,
      wholesalePrice: 165,
      stock: 10
    });

    existingLooseProduct = await Product.create({
      name: 'Toor Dal Premium',
      brand: 'Ganesh',
      category: 'dal_pulses',
      unit: 'kg',
      price: 150,
      allowLooseSelling: true,
      pricePerKg: 150,
      stock: 0,
      stockGrams: 2000
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (origGemini !== undefined) process.env.GEMINI_API_KEY = origGemini;
    else delete process.env.GEMINI_API_KEY;
    if (origAutoSearch !== undefined) process.env.PRODUCT_IMAGE_AUTO_SEARCH = origAutoSearch;
    else delete process.env.PRODUCT_IMAGE_AUTO_SEARCH;
  });

  test('rejects invalid non-bill binary content (magic byte check) and customer access', async () => {
    const custRes = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${customerToken}`)
      .attach('bill', PNG_BUFFER, 'bill.png');
    expect(custRes.statusCode).toBe(403);

    const fakePdf = Buffer.from('NOT_A_REAL_PDF_OR_IMAGE');
    const badMagic = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('bill', fakePdf, { filename: 'fake.png', contentType: 'image/png' });
    expect(badMagic.statusCode).toBe(400);
  });

  test('records honest failed scan when GEMINI_API_KEY is not configured without inventing fake items', async () => {
    const res = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('bill', PNG_BUFFER, { filename: 'invoice1.png', contentType: 'image/png' });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.status).toBe('failed');
    expect(res.body.data.extractionStatus).toBe('failed');
    expect(res.body.data.extractionError).toMatch(/GEMINI_API_KEY/i);
    expect(res.body.data.items).toHaveLength(0);
  });

  test('scans bill with mocked Gemini OCR, matches existing + loose + new products, protects selling prices unless explicitly opted in, and blocks duplicate bills', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    const mockGeminiPayload = {
      supplierName: 'Mahalaxmi Wholesale',
      supplierGstin: '27ABCDE1234F1Z5',
      invoiceNumber: 'INV-2026-009',
      invoiceDate: '2026-04-01',
      totalAmount: 5500,
      items: [
        {
          name: 'Fortune Mustard Oil 1L',
          brand: 'Fortune',
          packSize: '1L',
          unit: 'l',
          quantity: 12,
          purchasePrice: 140,
          mrp: 195,
          gstPercent: 5,
          lineTotal: 1680
        },
        {
          name: 'Toor Dal Premium',
          brand: 'Ganesh',
          packSize: '1kg',
          unit: 'kg',
          quantity: 10,
          purchasePrice: 120,
          mrp: 160,
          gstPercent: 0,
          lineTotal: 1200
        },
        {
          name: 'MTR Garam Masala',
          brand: 'MTR',
          packSize: '100g',
          unit: 'packet',
          quantity: 20,
          purchasePrice: 62,
          mrp: 85,
          gstPercent: 12,
          lineTotal: 1240
        }
      ]
    };

    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(mockGeminiPayload) }]
            }
          }
        ]
      })
    });

    const scanRes = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${managerToken}`)
      .field('supplierId', String(supplier._id))
      .attach('bill', PNG_BUFFER, { filename: 'mahalaxmi-inv-009.png', contentType: 'image/png' });

    expect(scanRes.statusCode).toBe(201);
    const bill = scanRes.body.data;
    expect(bill.status).toBe('pending_review');
    expect(bill.items).toHaveLength(3);

    // Line 1 matched Fortune Mustard Oil 1L; price update MUST default to false
    expect(String(bill.items[0].matchedProduct)).toBe(String(existingUnitProduct._id));
    expect(bill.items[0].recommendedAction).toBe('restock');
    expect(bill.items[0].approvePriceUpdate).toBe(false);

    // Line 2 matched loose Toor Dal Premium and computed 10 kg = 10000 grams
    expect(String(bill.items[1].matchedProduct)).toBe(String(existingLooseProduct._id));
    expect(bill.items[1].isLooseRestock).toBe(true);
    expect(bill.items[1].stockGramsToAdd).toBe(10000);

    // Line 3 flagged as new product; photo lookup disabled for this fixture.
    expect(bill.items[2].recommendedAction).toBe('create_new');
    expect(bill.items[2].imageSearch.manualImageRequired).toBe(true);

    // Inventory MUST NOT change before admin approval
    const oilBeforeApprove = await Product.findById(existingUnitProduct._id);
    expect(oilBeforeApprove.stock).toBe(10);

    // Duplicate file upload MUST be rejected with 409
    const dupFileRes = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('supplierId', String(supplier._id))
      .attach('bill', PNG_BUFFER, { filename: 'mahalaxmi-inv-009.png', contentType: 'image/png' });
    expect(dupFileRes.statusCode).toBe(409);
    expect(dupFileRes.body.code).toBe('DUPLICATE_BILL');

    // Manager CANNOT approve (admin-only)
    const mgrApprove = await request(app)
      .post(`/api/supplier-bills/${bill._id}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(mgrApprove.statusCode).toBe(403);

    // Admin approves WITHOUT checking approvePriceUpdate on Line 1 -> stock updates, price stays 175!
    const approveRes = await request(app)
      .post(`/api/supplier-bills/${bill._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ items: bill.items, supplierId: supplier._id });

    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body.data.status).toBe('approved');
    expect(approveRes.body.data.approvalSummary.restockedCount).toBe(2);
    expect(approveRes.body.data.approvalSummary.createdCount).toBe(1);
    expect(approveRes.body.data.approvalSummary.priceUpdatedCount).toBe(0);

    const oilAfter = await Product.findById(existingUnitProduct._id);
    expect(oilAfter.stock).toBe(22); // 10 + 12
    expect(oilAfter.price).toBe(175); // UNCHANGED without explicit approvePriceUpdate

    const dalAfter = await Product.findById(existingLooseProduct._id);
    expect(dalAfter.stockGrams).toBe(12000); // 2000 + 10000

    const newProduct = await Product.findOne({ name: /MTR Garam Masala/i });
    expect(newProduct).toBeTruthy();
    expect(newProduct.stock).toBe(20);

    // PO & supplier balance updated
    const updatedSupplier = await Supplier.findById(supplier._id);
    expect(updatedSupplier.balance).toBeGreaterThan(1000);
    const po = await PurchaseOrder.findById(approveRes.body.data.approvalSummary.purchaseOrderId);
    expect(po).toBeTruthy();
    expect(po.items).toHaveLength(3);

    // Double-approval MUST be blocked with 409
    const doubleApprove = await request(app)
      .post(`/api/supplier-bills/${bill._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ items: bill.items });
    expect(doubleApprove.statusCode).toBe(409);

    // Duplicate invoice key with a DIFFERENT file buffer MUST also be detected and rejected
    const modifiedPng = Buffer.concat([PNG_BUFFER, Buffer.from([0x00, 0x01])]);
    const dupInvoiceRes = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('supplierId', String(supplier._id))
      .attach('bill', modifiedPng, { filename: 'rescan.png', contentType: 'image/png' });
    expect(dupInvoiceRes.statusCode).toBe(409);
    expect(dupInvoiceRes.body.code).toBe('DUPLICATE_BILL');
  });

  test('updates selling price ONLY when admin explicitly sets approvePriceUpdate=true, and reject does not alter inventory', async () => {
    const bill = await SupplierBill.create({
      supplier: supplier._id,
      invoiceNumber: 'INV-PRICE-TEST',
      fileHash: 'unique-hash-price-test',
      fileName: 'price-test.png',
      fileMimeType: 'image/png',
      extractionProvider: 'gemini',
      extractionStatus: 'parsed',
      status: 'pending_review',
      uploadedBy: admin._id,
      items: [
        {
          lineIndex: 1,
          rawName: 'Fortune Mustard Oil 1L',
          unit: 'l',
          quantityPurchased: 5,
          purchasePrice: 150,
          mrp: 210,
          lineTotal: 750,
          suggestedSellingPrice: 189,
          suggestedWholesalePrice: 179,
          matchStatus: 'matched',
          matchConfidence: 98,
          matchedProduct: existingUnitProduct._id,
          recommendedAction: 'restock',
          approvePriceUpdate: true
        }
      ]
    });

    const approveRes = await request(app)
      .post(`/api/supplier-bills/${bill._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ items: bill.items, createPurchaseOrder: false });

    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body.data.approvalSummary.priceUpdatedCount).toBe(1);

    const updatedOil = await Product.findById(existingUnitProduct._id);
    expect(updatedOil.stock).toBe(15);
    expect(updatedOil.price).toBe(189);
    expect(updatedOil.wholesalePrice).toBe(179);

    // Reject flow
    const rejectBill = await SupplierBill.create({
      fileHash: 'unique-hash-reject-test',
      fileName: 'bad-bill.png',
      fileMimeType: 'image/png',
      extractionStatus: 'needs_review',
      status: 'pending_review',
      uploadedBy: admin._id,
      items: [
        {
          lineIndex: 1,
          rawName: 'Should Not Commit',
          quantityPurchased: 100,
          purchasePrice: 50,
          recommendedAction: 'create_new'
        }
      ]
    });

    const rejectRes = await request(app)
      .post(`/api/supplier-bills/${rejectBill._id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'Blurry invoice scan' });
    expect(rejectRes.statusCode).toBe(200);
    expect(rejectRes.body.data.status).toBe('rejected');

    const neverCreated = await Product.findOne({ name: /Should Not Commit/i });
    expect(neverCreated).toBeNull();
  });

  test('photo candidate requires exact brand, variant and normalized pack size', () => {
    const { candidateFor, isReliableImageUrl, packOf } = require('../services/imageSearchService');
    const p = {
      code: '8901058850680', product_name: 'Maggi Masala Noodles', brands: ['xx:maggi'],
      quantity: '280g', image_front_url: 'https://images.openfoodfacts.org/images/products/890/105/885/0680/front_en.5.400.jpg'
    };
    const wanted = { name: 'Maggi Masala Noodles', brand: 'Maggi', packSize: '280g' };
    expect(candidateFor(wanted, [p])).toEqual(p);
    expect(candidateFor({ ...wanted, brand: '' }, [p])).toEqual(p);
    expect(candidateFor({ ...wanted, brand: 'Other' }, [p])).toBeNull();
    expect(candidateFor({ ...wanted, packSize: '70g' }, [p])).toBeNull();
    expect(candidateFor({ ...wanted, name: 'Maggi Cheese Masala Noodles' }, [p])).toBeNull();
    expect(candidateFor({ ...wanted, name: 'Masala Noodles', brand: '' }, [p])).toBeNull();
    expect(packOf('1 kg')).toEqual(packOf('1000g'));
    expect(packOf('100 g x 2')).toBeNull();
    expect(isReliableImageUrl('https://images.openfoodfacts.org.evil.test/image.jpg')).toBe(false);
    expect(isReliableImageUrl(p.image_front_url, '8901234567890')).toBe(false);
  });

  test('Google Images fallback strips invoice noise and returns review-only exact-pack candidates', async () => {
    const { productSearchName, webCandidateFor, searchGoogleImage } = require('../services/imageSearchService');
    const input = { name: 'CDM CRACKLE 36G RS.50..', brand: 'Cadbury', packSize: '36g' };
    const photo = 'https://cdn.example.com/crackle.jpg';
    const hit = { title: 'Cadbury Dairy Milk Crackle Chocolate 36g', original: photo, link: 'https://www.example.com/crackle' };
    expect(productSearchName(input.name, input.brand)).toBe('cadbury dairy milk crackle');
    expect(productSearchName('PERK 10.3GX48 UNIT RS.5', 'Perk')).toBe('cadbury perk');
    expect(webCandidateFor(input, [{ ...hit, title: 'Cadbury Dairy Milk Crackle 30g' }])).toBeNull();
    expect(webCandidateFor(input, [{ ...hit, title: 'Cadbury Dairy Milk Fruit & Nut 36g' }])).toBeNull();
    expect(webCandidateFor(input, [{ ...hit, original: 'https://127.0.0.1/photo.jpg' }])).toBeNull();
    const original = process.env.SERPAPI_API_KEY;
    process.env.SERPAPI_API_KEY = 'test-key';
    const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: { images_results: [hit] } });
    try {
      const result = await searchGoogleImage(input, { found: false, imageUrl: '' });
      expect(result).toMatchObject({ found: false, imageUrl: '', suggestedImageUrl: photo, source: 'google_images', confidence: 'review' });
      expect(get).toHaveBeenCalledWith('https://serpapi.com/search.json', expect.objectContaining({
        params: expect.objectContaining({ q: 'cadbury dairy milk crackle 36g India product pack', engine: 'google_images' })
      }));
    } finally {
      if (original === undefined) delete process.env.SERPAPI_API_KEY;
      else process.env.SERPAPI_API_KEY = original;
    }
  });

  test('new scan lines receive an exact photo without requiring a manual URL', async () => {
    process.env.PRODUCT_IMAGE_AUTO_SEARCH = 'true';
    const { enrichBillItems } = require('../services/billScannerService');
    const imageUrl = 'https://images.openfoodfacts.org/images/products/890/105/885/0680/front_en.5.400.jpg';
    const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: { hits: [{
      code: '8901058850680', product_name: 'Maggi Masala Noodles', brands: ['xx:maggi'], quantity: '280g', image_front_url: imageUrl
    }] } });
    const items = await enrichBillItems([{
      lineIndex: 1, rawName: 'Maggi Masala Noodles', brand: 'Maggi', packSize: '280g',
      category: 'packaged_food', unit: 'packet', quantityPurchased: 2, purchasePrice: 50, mrp: 60
    }], []);
    expect(items[0].matchStatus).toBe('new');
    expect(items[0].imageSearch).toMatchObject({ found: true, imageUrl, manualImageRequired: false, source: 'open_food_facts' });
    expect(get).toHaveBeenCalledTimes(1);
  });

  test('automatically attaches exact licensed pack photo when approving an old pending bill', async () => {
    process.env.PRODUCT_IMAGE_AUTO_SEARCH = 'true';
    const code = '8901234567890';
    const photo = `https://images.openfoodfacts.org/images/products/890/123/456/7890/front_en.1.400.jpg`;
    jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: { hits: [
      { code, product_name: 'MTR Garam Masala', brands: ['xx:mtr'], quantity: '100g', image_front_url: photo }
    ] } });
    const bill = await SupplierBill.create({
      uploadedBy: admin._id, supplier: supplier._id, status: 'pending_review', extractionStatus: 'parsed',
      invoiceNumber: 'AUTO-PHOTO-TEST', items: [{
        lineIndex: 1, rawName: 'MTR Garam Masala', brand: 'MTR', packSize: '100g',
        category: 'spices', quantityPurchased: 2, purchasePrice: 35, suggestedSellingPrice: 50,
        recommendedAction: 'create_new'
      }]
    });
    const res = await request(app).post(`/api/supplier-bills/${bill._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`).send({ createPurchaseOrder: false });
    expect(res.statusCode).toBe(200);
    const product = await Product.findOne({ name: /MTR Garam Masala/i });
    expect(product.image).toBe(photo);
    expect(product.images).toEqual([photo]);
    expect(res.body.data.items[0].imageSearch.source).toBe('open_food_facts');
  });

  test('accepts authentic PDF, JPG, and WebP bills and sends API key via x-goog-api-key header', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-header-key';

    const cases = [
      { buffer: PDF_BUFFER, filename: 'invoice.pdf', mime: 'application/pdf', inv: 'INV-PDF-01' },
      { buffer: JPG_BUFFER, filename: 'invoice.jpg', mime: 'image/jpeg', inv: 'INV-JPG-01' },
      { buffer: WEBP_BUFFER, filename: 'invoice.webp', mime: 'image/webp', inv: 'INV-WEBP-01' }
    ];

    for (const tc of cases) {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      supplierName: 'Mahalaxmi Wholesale',
                      invoiceNumber: tc.inv,
                      totalAmount: 1400,
                      items: [
                        {
                          name: 'Fortune Mustard Oil 1L',
                          brand: 'Fortune',
                          unit: 'l',
                          quantity: 10,
                          purchasePrice: 140,
                          lineTotal: 1400
                        }
                      ]
                    })
                  }
                ]
              }
            }
          ]
        })
      });

      const res = await request(app)
        .post('/api/supplier-bills/scan')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('supplierId', String(supplier._id))
        .attach('bill', tc.buffer, { filename: tc.filename, contentType: tc.mime });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.fileMimeType).toBe(tc.mime);
      expect(res.body.data.status).toBe('pending_review');
      expect(res.body.data.items).toHaveLength(1);

      const [calledUrl, fetchOptions] = fetchSpy.mock.calls[0];
      expect(calledUrl).not.toContain('key=');
      expect(fetchOptions.headers['x-goog-api-key']).toBe('test-gemini-header-key');
      fetchSpy.mockRestore();
    }
  });

  test('rejects supplier bill files exceeding 15 MB limit cleanly without creating DB records', async () => {
    const oversizedBuffer = Buffer.concat([
      PDF_BUFFER,
      Buffer.alloc(15 * 1024 * 1024 + 1024, 0x20)
    ]);

    const res = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('bill', oversizedBuffer, { filename: 'huge-bill.pdf', contentType: 'application/pdf' });

    expect(res.statusCode).toBe(413);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/15\s*MB/i);

    const count = await SupplierBill.countDocuments();
    expect(count).toBe(0);
  });

  test('prevents partial inventory mutation on multi-item validation failure and rolls back mid-commit transaction errors', async () => {
    // Part A: Line 1 valid restock, Line 2 invalid restock (missing matchedProduct) -> zero partial stock mutation
    const invalidMultiBill = await SupplierBill.create({
      supplier: supplier._id,
      invoiceNumber: 'INV-PREFLIGHT-FAIL',
      fileHash: 'hash-preflight-fail',
      fileName: 'preflight-fail.png',
      fileMimeType: 'image/png',
      extractionStatus: 'needs_review',
      status: 'pending_review',
      uploadedBy: admin._id,
      items: [
        {
          lineIndex: 1,
          rawName: 'Fortune Mustard Oil 1L',
          unit: 'l',
          quantityPurchased: 8,
          purchasePrice: 140,
          lineTotal: 1120,
          matchedProduct: existingUnitProduct._id,
          recommendedAction: 'restock'
        },
        {
          lineIndex: 2,
          rawName: 'Broken Item Without Match',
          unit: 'packet',
          quantityPurchased: 5,
          purchasePrice: 50,
          lineTotal: 250,
          recommendedAction: 'restock'
        }
      ]
    });

    const failRes = await request(app)
      .post(`/api/supplier-bills/${invalidMultiBill._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ items: invalidMultiBill.items, supplierId: supplier._id });

    expect(failRes.statusCode).toBe(400);
    const oilAfterInvalid = await Product.findById(existingUnitProduct._id);
    expect(oilAfterInvalid.stock).toBe(10);
    const billAfterInvalid = await SupplierBill.findById(invalidMultiBill._id);
    expect(billAfterInvalid.status).toBe('pending_review');
    expect(await PurchaseOrder.countDocuments()).toBe(0);

    // Part B: Mid-commit failure during PurchaseOrder creation -> MongoDB ReplicaSet transaction rolls back stock & bill
    const rollbackBill = await SupplierBill.create({
      supplier: supplier._id,
      invoiceNumber: 'INV-ROLLBACK-01',
      fileHash: 'hash-rollback-01',
      fileName: 'rollback.png',
      fileMimeType: 'image/png',
      extractionStatus: 'parsed',
      status: 'pending_review',
      uploadedBy: admin._id,
      items: [
        {
          lineIndex: 1,
          rawName: 'Fortune Mustard Oil 1L',
          unit: 'l',
          quantityPurchased: 7,
          purchasePrice: 140,
          lineTotal: 980,
          matchedProduct: existingUnitProduct._id,
          recommendedAction: 'restock'
        }
      ]
    });

    jest.spyOn(PurchaseOrder, 'create').mockRejectedValueOnce(new Error('Simulated PO write failure'));

    const rollbackRes = await request(app)
      .post(`/api/supplier-bills/${rollbackBill._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ items: rollbackBill.items, supplierId: supplier._id, createPurchaseOrder: true });

    expect(rollbackRes.statusCode).toBeGreaterThanOrEqual(400);
    if (supportsTransactions()) {
      const oilAfterRollback = await Product.findById(existingUnitProduct._id);
      expect(oilAfterRollback.stock).toBe(10);
      const billAfterRollback = await SupplierBill.findById(rollbackBill._id);
      expect(billAfterRollback.status).toBe('pending_review');
      const supAfterRollback = await Supplier.findById(supplier._id);
      expect(supAfterRollback.balance).toBe(1000);
    }
  });

  test('blocks concurrent approval attempts so stock and purchase order are committed only once', async () => {
    const bill = await SupplierBill.create({
      supplier: supplier._id,
      invoiceNumber: 'INV-CONCURRENT-01',
      fileHash: 'hash-concurrent-01',
      fileName: 'concurrent.png',
      fileMimeType: 'image/png',
      extractionStatus: 'parsed',
      status: 'pending_review',
      uploadedBy: admin._id,
      items: [
        {
          lineIndex: 1,
          rawName: 'Fortune Mustard Oil 1L',
          unit: 'l',
          quantityPurchased: 12,
          purchasePrice: 140,
          lineTotal: 1680,
          matchedProduct: existingUnitProduct._id,
          recommendedAction: 'restock'
        }
      ]
    });

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/supplier-bills/${bill._id}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ items: bill.items, supplierId: supplier._id }),
      request(app)
        .post(`/api/supplier-bills/${bill._id}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ items: bill.items, supplierId: supplier._id })
    ]);

    const statuses = [r1.statusCode, r2.statusCode].sort();
    expect(statuses).toEqual([200, 409]);

    const oilAfter = await Product.findById(existingUnitProduct._id);
    expect(oilAfter.stock).toBe(22); // 10 + 12 once, never 34

    const poCount = await PurchaseOrder.countDocuments({ supplier: supplier._id });
    expect(poCount).toBe(1);
  });

  test('falls back to secondary Gemini model when primary model returns HTTP 503 UNAVAILABLE', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-fallback-key';

    const fetchSpy = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: async () => JSON.stringify({
          error: {
            code: 503,
            message: 'This model is currently experiencing high demand.',
            status: 'UNAVAILABLE'
          }
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      supplierName: 'Mahalaxmi Wholesale',
                      invoiceNumber: 'INV-FALLBACK-503',
                      totalAmount: 700,
                      items: [
                        {
                          name: 'Fortune Mustard Oil 1L',
                          brand: 'Fortune',
                          unit: 'l',
                          quantity: 5,
                          purchasePrice: 140,
                          lineTotal: 700
                        }
                      ]
                    })
                  }
                ]
              }
            }
          ]
        })
      });

    const res = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('supplierId', String(supplier._id))
      .attach('bill', PNG_BUFFER, { filename: 'fallback-503.png', contentType: 'image/png' });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.status).toBe('pending_review');
    expect(res.body.data.extractionProvider).toBe('gemini-2.5-flash-lite');
    expect(res.body.data.items).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0][0]).toContain('gemini-2.5-flash:generateContent');
    expect(fetchSpy.mock.calls[1][0]).toContain('gemini-2.5-flash-lite:generateContent');
  });

  test('formats concise user-friendly message without raw JSON when all Gemini models return HTTP 503', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-503-key';

    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => JSON.stringify({
        error: {
          code: 503,
          message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.',
          status: 'UNAVAILABLE'
        }
      })
    });

    const res = await request(app)
      .post('/api/supplier-bills/scan')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('bill', PNG_BUFFER, { filename: 'all-503.png', contentType: 'image/png' });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.status).toBe('failed');
    expect(res.body.data.extractionStatus).toBe('failed');
    expect(res.body.data.extractionError).toMatch(/high demand \(HTTP 503\)/i);
    expect(res.body.data.extractionError).not.toContain('{');
    expect(res.body.data.extractionError).not.toContain('UNAVAILABLE');
  });
});
