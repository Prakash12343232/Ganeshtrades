const crypto = require('crypto');
const request = require('supertest');
const app = require('../server');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');

const extractRefreshCookie = (headers = {}) => {
  const setCookies = headers['set-cookie'] || [];
  const match = setCookies.find((c) => c.startsWith('gt_refresh='));
  return match ? match.split(';')[0] : null;
};

describe('/api/auth/refresh and /api/auth/logout security regressions', () => {
  let user;

  beforeEach(async () => {
    user = await User.create({
      name: 'Refresh Security User',
      mobile: '9876543999',
      password: 'Password@123',
      role: 'customer',
      isActive: true
    });
  });

  it('rejects anonymous refresh with no cookie (401) and sets no-store headers without minting tokens', async () => {
    const res = await request(app).post('/api/auth/refresh');
    expect(res.statusCode).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.token).toBeUndefined();
    expect(res.headers['cache-control']).toMatch(/no-store/i);
    expect(res.headers['pragma']).toBe('no-cache');
  });

  it('rejects malformed or oversized refresh cookies and clears gt_refresh', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `gt_refresh=${'a'.repeat(300)}`);
    expect(res.statusCode).toBe(401);
    expect(res.body.token).toBeUndefined();
    expect(res.headers['set-cookie']).toEqual(expect.arrayContaining([
      expect.stringContaining('gt_refresh=;')
    ]));
  });

  it('blocks CSRF attempts from untrusted Origin, Origin: null, untrusted Referer, or cross-site Sec-Fetch-Site without Origin', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ mobile: user.mobile, password: 'Password@123' });
    const cookie = extractRefreshCookie(loginRes.headers);
    expect(cookie).toBeTruthy();

    const evilOrigin = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil-attacker.example');
    expect(evilOrigin.statusCode).toBe(403);
    expect(evilOrigin.body.token).toBeUndefined();

    const nullOrigin = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie)
      .set('Origin', 'null');
    expect(nullOrigin.statusCode).toBe(403);

    const evilReferer = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie)
      .set('Referer', 'https://evil-attacker.example/exploit.html');
    expect(evilReferer.statusCode).toBe(403);

    const noOriginCrossSite = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie)
      .set('Sec-Fetch-Site', 'cross-site');
    expect(noOriginCrossSite.statusCode).toBe(403);

    const evilLogout = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil-attacker.example');
    expect(evilLogout.statusCode).toBe(403);

    // Verify legitimate production frontend Origin still works cleanly even with Sec-Fetch-Site: cross-site
    const legitRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie)
      .set('Origin', 'https://ganeshtrades.vercel.app')
      .set('Sec-Fetch-Site', 'cross-site');
    expect(legitRefresh.statusCode).toBe(200);
    expect(legitRefresh.body.token).toBeDefined();
    expect(String(legitRefresh.body.user?.id)).toBe(String(user._id));
    expect(String(legitRefresh.body.user?._id)).toBe(String(user._id));
  });

  it('rejects expired sessions and marks them revoked', async () => {
    const rawToken = crypto.randomBytes(48).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const session = await AuthSession.create({
      user: user._id,
      tokenHash,
      familyId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() - 60 * 1000)
    });

    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `gt_refresh=${rawToken}`);
    expect(res.statusCode).toBe(401);
    expect(res.body.token).toBeUndefined();

    const updated = await AuthSession.findById(session._id);
    expect(updated.revokedAt).toBeTruthy();
  });

  it('rejects refresh for deactivated users and revokes the session family', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ mobile: user.mobile, password: 'Password@123' });
    const cookie = extractRefreshCookie(loginRes.headers);

    await User.findByIdAndUpdate(user._id, { isActive: false });

    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie);
    expect(res.statusCode).toBe(401);
    expect(res.body.token).toBeUndefined();

    const activeSessions = await AuthSession.countDocuments({ user: user._id, revokedAt: null });
    expect(activeSessions).toBe(0);
  });

  it('revokes the whole token family on rotated refresh token replay', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ mobile: user.mobile, password: 'Password@123' });
    const firstCookie = extractRefreshCookie(loginRes.headers);

    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', firstCookie);
    expect(refreshRes.statusCode).toBe(200);
    expect(String(refreshRes.body.user?.id)).toBe(String(user._id));
    const secondCookie = extractRefreshCookie(refreshRes.headers);
    expect(secondCookie).toBeTruthy();
    expect(secondCookie).not.toBe(firstCookie);

    // Attacker replays old firstCookie -> rejected & revokes entire family
    const replayRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', firstCookie);
    expect(replayRes.statusCode).toBe(401);

    // Victim's replacement secondCookie is now revoked as part of theft defense
    const followUp = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', secondCookie);
    expect(followUp.statusCode).toBe(401);
  });

  it('prevents double-minting under concurrent refresh requests', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ mobile: user.mobile, password: 'Password@123' });
    const cookie = extractRefreshCookie(loginRes.headers);

    const [r1, r2] = await Promise.all([
      request(app).post('/api/auth/refresh').set('Cookie', cookie),
      request(app).post('/api/auth/refresh').set('Cookie', cookie)
    ]);

    const statuses = [r1.statusCode, r2.statusCode].sort();
    expect(statuses).toEqual([200, 401]);
  });

  it('revokes active refresh sessions and clears gt_refresh cookie on password change and logout-all', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ mobile: user.mobile, password: 'Password@123' });
    const cookie = extractRefreshCookie(loginRes.headers);
    const accessToken = loginRes.body.token;

    const pwRes = await request(app)
      .put('/api/auth/password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'Password@123', newPassword: 'NewPassword@456' });
    expect(pwRes.statusCode).toBe(200);
    const clearedCookie = (pwRes.headers['set-cookie'] || []).find((c) => c.startsWith('gt_refresh=;'));
    expect(clearedCookie).toBeTruthy();
    expect(clearedCookie).toContain('Path=/api/auth');
    expect(clearedCookie).toContain('HttpOnly');

    const refreshAfterPw = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie);
    expect(refreshAfterPw.statusCode).toBe(401);

    const login2 = await request(app)
      .post('/api/auth/login')
      .send({ mobile: user.mobile, password: 'NewPassword@456' });
    const cookie2 = extractRefreshCookie(login2.headers);

    const logoutAll = await request(app)
      .post('/api/auth/logout-all')
      .set('Authorization', `Bearer ${login2.body.token}`);
    expect(logoutAll.statusCode).toBe(200);

    const refreshAfterLogoutAll = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie2);
    expect(refreshAfterLogoutAll.statusCode).toBe(401);
  });
});
