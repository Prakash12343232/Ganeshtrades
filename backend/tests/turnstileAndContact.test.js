const request = require('supertest');
const axios = require('axios');
const app = require('../server');
const Notification = require('../models/Notification');
const { isOriginAllowed } = require('../utils/origin');

jest.mock('axios');

describe('Cloudflare Turnstile, Contact Enquiry & Cloudflare Pages Origins', () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.TURNSTILE_SECRET_KEY;
    delete process.env.RESEND_API_KEY;
    delete process.env.ORDER_NOTIFY_EMAIL;
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('allows Cloudflare Pages production and branch preview origins in CORS check', () => {
    expect(isOriginAllowed('https://ganeshtrades.pages.dev')).toBe(true);
    expect(isOriginAllowed('https://feat-cloudflare-upi-commercial.ganeshtrades.pages.dev')).toBe(true);
    expect(isOriginAllowed('https://evil.pages.dev')).toBe(false);
  });

  it('accepts /api/contact enquiry when Turnstile is disabled and creates admin notification + sends email', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.ORDER_NOTIFY_EMAIL = 'owner@ganeshtrades.com';
    axios.post.mockResolvedValueOnce({ data: { id: 'email_contact_1' } });

    const res = await request(app)
      .post('/api/contact')
      .send({
        name: 'Suresh Hotel',
        phone: '9876543210',
        email: 'suresh@hotel.in',
        message: 'We need weekly bulk basmati rice and toor dal quotes.'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);

    const notif = await Notification.findOne({ title: '📩 Website Enquiry' });
    expect(notif).toBeTruthy();
    expect(notif.message).toContain('Suresh Hotel');

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post.mock.calls[0][0]).toBe('https://api.resend.com/emails');
    expect(axios.post.mock.calls[0][1].subject).toContain('Suresh Hotel');
  });

  it('rejects /api/contact and /api/auth/login without valid Turnstile token when TURNSTILE_SECRET_KEY is configured', async () => {
    process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';

    const missingRes = await request(app)
      .post('/api/contact')
      .send({
        name: 'Bot User',
        message: 'Spam message longer than ten characters.'
      });
    expect(missingRes.statusCode).toBe(400);
    expect(missingRes.body.code).toBe('TURNSTILE_FAILED');

    const loginMissing = await request(app)
      .post('/api/auth/login')
      .send({ mobile: '9876543210', password: 'Password@123' });
    expect(loginMissing.statusCode).toBe(400);
    expect(loginMissing.body.code).toBe('TURNSTILE_FAILED');

    // Failed Turnstile siteverify response -> rejected
    axios.post.mockResolvedValueOnce({ data: { success: false, 'error-codes': ['invalid-input-response'] } });
    const badTokenRes = await request(app)
      .post('/api/contact')
      .send({
        name: 'Real User',
        message: 'Hello, checking wholesale availability for oils.',
        turnstileToken: 'bad-token'
      });
    expect(badTokenRes.statusCode).toBe(400);
    expect(badTokenRes.body.code).toBe('TURNSTILE_FAILED');

    // Valid Turnstile siteverify response -> accepted
    axios.post.mockResolvedValueOnce({ data: { success: true } });
    const okRes = await request(app)
      .post('/api/contact')
      .send({
        name: 'Real User',
        message: 'Hello, checking wholesale availability for oils.',
        turnstileToken: 'valid-token'
      });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.success).toBe(true);
    expect(axios.post).toHaveBeenCalledWith(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      expect.stringContaining('response=valid-token'),
      expect.any(Object)
    );
  });
});
