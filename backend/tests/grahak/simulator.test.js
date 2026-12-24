'use strict';

const { CustomerSimulator } = require('../../services/grahak/customerSimulator');
const { OpenRouterProvider } = require('../../services/grahak/openRouterProvider');
const { CatalogReader, runBusinessRuleChecks, ISOLATED_PRICING_FIXTURES } = require('../../services/grahak/catalogReader');
const { BrowserTestService } = require('../../services/grahak/browserTestService');

describe('GRAHAK AI simulator & business-rule verification', () => {
  test('verifies exact Ganesh Trades business rules (pro-rata ₹37.50, no VIP, CartContext mismatch, no 60-day rule)', () => {
    const { checks, findings } = runBusinessRuleChecks(ISOLATED_PRICING_FIXTURES);
    const byId = Object.fromEntries(checks.map(c => [c.id, c]));

    expect(byId['BR-001'].status).toBe('passed');
    expect(byId['BR-001'].actual['250g']).toBe(37.5);
    expect(byId['BR-001'].actual['500g']).toBe(75);
    expect(byId['BR-001'].actual['1kg']).toBe(150);

    expect(byId['BR-002'].actual.vip).toBe('not_in_schema');
    expect(byId['BR-003'].status).toBe('warning'); // CartContext fixed-pack preview discrepancy
    expect(byId['BR-004'].actual.automated60DayPriceRule).toBe(false);
    expect(byId['BR-004'].actual.manualKhataLockImplemented).toBe(true);
    expect(byId['BR-006'].actual.kharadiDistanceKm).toBeLessThan(15);
    expect(byId['BR-006'].actual.hinjewadiDistanceKm).toBeGreaterThan(15);
    expect(findings.length).toBeGreaterThanOrEqual(4);
  });

  test('runs 100-persona offline simulation with 10-step journeys and zero browser driver crash', async () => {
    const simulator = new CustomerSimulator({
      openRouter: new OpenRouterProvider({ fetchFn: jest.fn() }),
      catalogReader: new CatalogReader({ fetchFn: jest.fn() }),
      browserTester: new BrowserTestService({
        fetchFn: jest.fn(),
        playwrightLoader: () => ({ available: false, moduleName: null, chromium: null })
      })
    });

    const outcome = await simulator.runSimulation({
      seed: 'sim-test-100',
      personaLimit: 100,
      concurrency: 3,
      mode: 'offline',
      includeBrowserChecks: true
    });

    expect(outcome.status).toBe('completed');
    expect(outcome.personas).toHaveLength(100);
    expect(outcome.results).toHaveLength(100);
    expect(outcome.results[0].journey).toHaveLength(10);
    expect(outcome.results[0].isSimulatedEstimate).toBe(true);
    expect(outcome.browserResults.summary.notRun).toBe(1);
    expect(outcome.catalogSnapshot.source).toBe('isolated_fixtures');
  });

  test('supports cancellation cleanly mid-run', async () => {
    let cancelNow = false;
    const simulator = new CustomerSimulator({
      batchSize: 5,
      openRouter: new OpenRouterProvider({ fetchFn: jest.fn() }),
      catalogReader: new CatalogReader({ fetchFn: jest.fn() }),
      browserTester: new BrowserTestService({ fetchFn: jest.fn() })
    });

    const outcome = await simulator.runSimulation(
      { seed: 'cancel-seed', personaLimit: 20, concurrency: 1, mode: 'offline', includeBrowserChecks: false },
      {
        isCancelled: () => cancelNow,
        onProgress: async info => {
          if (info.stage === 'simulating' && info.completed >= 5) {
            cancelNow = true;
          }
        }
      }
    );

    expect(outcome.status).toBe('cancelled');
    expect(outcome.results.length).toBeLessThan(20);
  });
});
