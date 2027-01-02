'use strict';

const request = require('supertest');
const app = require('../../server');
const User = require('../../models/User');
const GrahakTestRun = require('../../models/GrahakTestRun');
const { generateTestToken } = require('../setup');
const grahakController = require('../../controllers/grahakController');
const { CustomerSimulator } = require('../../services/grahak/customerSimulator');
const { OpenRouterProvider } = require('../../services/grahak/openRouterProvider');
const { CatalogReader } = require('../../services/grahak/catalogReader');
const { BrowserTestService } = require('../../services/grahak/browserTestService');

describe('GRAHAK AI API integration tests', () => {
  let adminToken;
  let managerToken;
  let customerToken;

  beforeEach(async () => {
    const admin = await User.create({
      name: 'Admin Tester',
      mobile: '9876543210',
      password: 'Password@123',
      role: 'admin',
      isActive: true
    });
    const manager = await User.create({
      name: 'Manager Tester',
      mobile: '9876543211',
      password: 'Password@123',
      role: 'manager',
      isActive: true
    });
    const customer = await User.create({
      name: 'Customer Tester',
      mobile: '9876543212',
      password: 'Password@123',
      role: 'customer',
      isActive: true
    });

    adminToken = generateTestToken(admin._id);
    managerToken = generateTestToken(manager._id);
    customerToken = generateTestToken(customer._id);

    grahakController._testHelpers.setSimulatorForTesting(new CustomerSimulator({
      openRouter: new OpenRouterProvider({ fetchFn: jest.fn() }),
      catalogReader: new CatalogReader({ fetchFn: jest.fn() }),
      browserTester: new BrowserTestService({ fetchFn: jest.fn() })
    }));
  });

  afterEach(() => {
    grahakController._testHelpers.resetActiveControllersForTesting();
    grahakController._testHelpers.setSimulatorForTesting(null);
  });

  test('denies unauthenticated, customer, and manager access to /api/grahak/*', async () => {
    const noAuth = await request(app).get('/api/grahak/status');
    expect(noAuth.status).toBe(401);

    const custRes = await request(app)
      .get('/api/grahak/status')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(custRes.status).toBe(403);

    const mgrRes = await request(app)
      .get('/api/grahak/runs')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrRes.status).toBe(403);
  });

  test('admin can read status, settings, and 100 persona preview', async () => {
    const statusRes = await request(app)
      .get('/api/grahak/status')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.readOnlyEnforced).toBe(true);

    const settingsRes = await request(app)
      .get('/api/grahak/settings')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.data.segments).toHaveLength(5);

    const personasRes = await request(app)
      .get('/api/grahak/personas?segment=hotel')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(personasRes.status).toBe(200);
    expect(personasRes.body.data.total).toBe(100);
    expect(personasRes.body.data.filteredCount).toBe(20);
  });

  test('blocks disabling readOnly and invalid target URLs', async () => {
    const disableRo = await request(app)
      .post('/api/grahak/runs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ readOnly: false, mode: 'offline' });
    expect(disableRo.status).toBe(403);

    const insecureUrl = await request(app)
      .post('/api/grahak/runs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetUrl: 'http://127.0.0.1:8080', mode: 'offline' });
    expect(insecureUrl.status).toBe(400);

    const ssrfUrl = await request(app)
      .post('/api/grahak/runs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetUrl: 'https://169.254.169.254/latest/meta-data/', mode: 'offline' });
    expect(ssrfUrl.status).toBe(403);
  });

  test('supports full run lifecycle: start, duplicate prevention, pause, resume, cancel, and report export', async () => {
    const adminUser = await User.findOne({ role: 'admin' });
    // Create an already-active run to verify duplicate prevention + pause/resume/cancel
    const activeDoc = await GrahakTestRun.create({
      runId: 'GRH-ACTIVE-001',
      createdBy: adminUser._id,
      status: 'running',
      stage: 'simulating',
      seed: 'seed-active',
      mode: 'offline'
    });

    const dupRes = await request(app)
      .post('/api/grahak/runs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'offline', seed: 'dup-attempt' });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.code).toBe('GRAHAK_RUN_ACTIVE');

    const pauseRes = await request(app)
      .post(`/api/grahak/runs/${activeDoc.runId}/pause`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.status).toBe('paused');

    const resumeRes = await request(app)
      .post(`/api/grahak/runs/${activeDoc.runId}/resume`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.data.status).toBe('running');

    const cancelRes = await request(app)
      .post(`/api/grahak/runs/${activeDoc.runId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('cancelled');

    // Now launch a complete 100-persona offline run synchronously (test-only flag)
    const runRes = await request(app)
      .post('/api/grahak/runs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        seed: 'complete-run-1',
        mode: 'offline',
        personaLimit: 100,
        includeBrowserChecks: true,
        waitForCompletion: true
      });
    expect(runRes.status).toBe(201);
    expect(runRes.body.data.status).toBe('completed');
    expect(runRes.body.data.progress.completed).toBe(100);

    const runId = runRes.body.data.runId;
    const jsonReport = await request(app)
      .get(`/api/grahak/runs/${runId}/report?format=json`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(jsonReport.status).toBe(200);
    expect(jsonReport.body.data.executiveSummary.personasSimulated).toBe(100);
    expect(jsonReport.body.data.productionSafety.mutationsExecuted).toBe(0);

    const htmlReport = await request(app)
      .get(`/api/grahak/runs/${runId}/report?format=html`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(htmlReport.status).toBe(200);
    expect(htmlReport.headers['content-type']).toMatch(/text\/html/i);
    expect(htmlReport.text).toContain(runId);

    const resultsRes = await request(app)
      .get(`/api/grahak/results?runId=${runId}&segment=retail`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(resultsRes.status).toBe(200);
    expect(resultsRes.body.data.filteredCount).toBe(20);
  });
});
