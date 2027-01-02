const request = require('supertest');
const axios = require('axios');
const app = require('../server');
const User = require('../models/User');
const ProductRequest = require('../models/ProductRequest');
const Notification = require('../models/Notification');
const { generateTestToken } = require('./setup');

describe('Phase 2 — Customer Product Requests & Official WhatsApp Notifications', () => {
  let admin, manager, customer1, customer2, adminToken, managerToken, cust1Token, cust2Token;
  const origToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const origPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  beforeEach(async () => {
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;

    admin = await User.create({ name: 'Admin', mobile: '9222222201', password: 'password123', role: 'admin' });
    manager = await User.create({ name: 'Manager', mobile: '9222222202', password: 'password123', role: 'manager' });
    customer1 = await User.create({
      name: 'Customer One',
      mobile: '9222222203',
      password: 'password123',
      role: 'customer',
      whatsappConsent: false
    });
    customer2 = await User.create({
      name: 'Customer Two',
      mobile: '9222222204',
      password: 'password123',
      role: 'customer',
      whatsappConsent: true,
      whatsappNumber: '9222222204'
    });

    adminToken = generateTestToken(admin._id);
    managerToken = generateTestToken(manager._id);
    cust1Token = generateTestToken(customer1._id);
    cust2Token = generateTestToken(customer2._id);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (origToken !== undefined) process.env.WHATSAPP_ACCESS_TOKEN = origToken;
    else delete process.env.WHATSAPP_ACCESS_TOKEN;
    if (origPhoneId !== undefined) process.env.WHATSAPP_PHONE_NUMBER_ID = origPhoneId;
    else delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  });

  test('validates product request input and prevents duplicate pending requests from same customer', async () => {
    const invalid = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({ productName: 'A' });
    expect(invalid.statusCode).toBe(400);

    const createRes = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({
        productName: 'Samrat Atta',
        brand: 'Samrat',
        packSize: '5 kg',
        quantityRequested: 4,
        unit: 'packet',
        expectedPrice: 240,
        whatsappConsent: false
      });

    expect(createRes.statusCode).toBe(201);
    expect(createRes.body.data.status).toBe('pending');

    // Admin notification generated
    const adminNotif = await Notification.findOne({ recipientRole: 'admin', type: 'product_request' });
    expect(adminNotif).toBeTruthy();

    // Same customer cannot submit duplicate pending request for same normalized item
    const dupRes = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({
        productName: 'samrat atta',
        brand: 'SAMRAT',
        packSize: '5kg',
        quantityRequested: 2
      });
    expect(dupRes.statusCode).toBe(409);

    // Different customer CAN request the same item and admin grouped view aggregates demand
    const cust2Create = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust2Token}`)
      .send({
        productName: 'Samrat Atta',
        brand: 'Samrat',
        packSize: '5kg',
        quantityRequested: 6,
        whatsappConsent: true
      });
    expect(cust2Create.statusCode).toBe(201);
    expect(cust2Create.body.groupedPendingCount).toBe(2);

    const adminList = await request(app)
      .get('/api/product-requests')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.statusCode).toBe(200);
    expect(adminList.body.counts.pending).toBe(2);
    expect(adminList.body.groupedSummary[0].totalRequests).toBe(2);
    expect(adminList.body.groupedSummary[0].totalQuantityRequested).toBe(10);
    expect(adminList.body.groupedSummary[0].uniqueCustomerCount).toBe(2);
  });

  test('reports honest WhatsApp statuses (skipped_no_consent & not_configured) on approval without faking sent', async () => {
    const r1 = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({ productName: 'Cold Pressed Oil', packSize: '1L', quantityRequested: 2, whatsappConsent: false });

    const r2 = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust2Token}`)
      .send({ productName: 'Cold Pressed Oil', packSize: '1L', quantityRequested: 3, whatsappConsent: true });

    // Manager cannot approve (admin-only)
    const mgrApprove = await request(app)
      .post(`/api/product-requests/${r1.body.data._id}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ availabilityText: 'In 2 days' });
    expect(mgrApprove.statusCode).toBe(403);

    // Requires ETA or date
    const noEta = await request(app)
      .post(`/api/product-requests/${r1.body.data._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(noEta.statusCode).toBe(400);

    // Approve group
    const approveRes = await request(app)
      .post(`/api/product-requests/${r1.body.data._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        availabilityText: 'Friday morning',
        approveGroup: true
      });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body.approvedCount).toBe(2);

    const updated1 = await ProductRequest.findById(r1.body.data._id);
    const updated2 = await ProductRequest.findById(r2.body.data._id);
    expect(updated1.notificationLog.whatsappStatus).toBe('skipped_no_consent');
    expect(updated1.notificationLog.whatsappSent).toBe(false);

    // Since WHATSAPP_ACCESS_TOKEN is unset, must record not_configured (never fake sent!)
    expect(updated2.notificationLog.whatsappStatus).toBe('not_configured');
    expect(updated2.notificationLog.whatsappSent).toBe(false);

    // Customer /my endpoint shows approval & ETA
    const myRes = await request(app)
      .get('/api/product-requests/my')
      .set('Authorization', `Bearer ${cust2Token}`);
    expect(myRes.statusCode).toBe(200);
    expect(myRes.body.data[0].status).toBe('approved');
    expect(myRes.body.data[0].availabilityText).toBe('Friday morning');
  });

  test('calls Meta WhatsApp Cloud API when configured & opted-in, and handles rejection + fulfillment', async () => {
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-wa-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';
    const postSpy = jest.spyOn(axios, 'post').mockResolvedValue({
      data: { messages: [{ id: 'wamid.test123' }] }
    });

    const r1 = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust2Token}`)
      .send({ productName: 'Organic Jaggery', packSize: '1kg', quantityRequested: 5, whatsappConsent: true });

    const approveRes = await request(app)
      .post(`/api/product-requests/${r1.body.data._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ availabilityText: 'Tomorrow 10 AM' });

    expect(approveRes.statusCode).toBe(200);
    expect(postSpy).toHaveBeenCalledTimes(1);
    const doc = await ProductRequest.findById(r1.body.data._id);
    expect(doc.notificationLog.whatsappStatus).toBe('sent');
    expect(doc.notificationLog.whatsappMessageId).toBe('wamid.test123');

    // Fulfill
    const fulfillRes = await request(app)
      .put(`/api/product-requests/${r1.body.data._id}/fulfill`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(fulfillRes.statusCode).toBe(200);
    expect(fulfillRes.body.data.status).toBe('fulfilled');

    // Rejection flow
    const r2 = await request(app)
      .post('/api/product-requests')
      .set('Authorization', `Bearer ${cust2Token}`)
      .send({ productName: 'Discontinued Candy', quantityRequested: 1, whatsappConsent: true });

    const rejectRes = await request(app)
      .post(`/api/product-requests/${r2.body.data._id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'Discontinued by supplier' });
    expect(rejectRes.statusCode).toBe(200);
    expect(rejectRes.body.data.status).toBe('rejected');
    expect(rejectRes.body.data.rejectionReason).toBe('Discontinued by supplier');
  });
});
