'use strict';

const { buildJsonReport, buildHtmlReport } = require('../../services/grahak/reportGenerator');

describe('GRAHAK AI reportGenerator', () => {
  test('generates structured JSON and XSS-sanitized HTML reports', () => {
    const mockRun = {
      runId: 'GRH-TEST-001',
      label: '<script>alert("xss")</script> Run',
      status: 'completed',
      mode: 'offline',
      seed: 'seed-1',
      targetUrl: 'https://ganeshtrades.vercel.app',
      apiBaseUrl: 'https://ganeshtrades1.onrender.com',
      personas: [{ customerId: 'GRAHAK-001' }],
      results: [{
        customerId: 'GRAHAK-001',
        name: 'Test <b>Shopper</b>',
        segment: 'retail',
        decision: 'would_purchase',
        objections: ['<img src=x onerror=alert(1)>']
      }],
      scores: {
        overall: { overallUxScore: 79.4, simulatedPurchaseIntention: 72.1 },
        decisions: { would_purchase: 1, hesitant: 0, would_abandon: 0 },
        segmentScores: [{ segment: 'retail', label: 'Retail', count: 1, overallUxScore: 79.4, pricingClarityScore: 82, deliveryInfoScore: 76, simulatedPurchaseIntention: 72.1, wouldPurchaseCount: 1, hesitantCount: 0, wouldAbandonCount: 0 }],
        commonObjections: [{ text: '<img src=x onerror=alert(1)>', count: 1, percentage: 100 }],
        improvementOpportunities: [{ text: 'Add ETA badge', count: 1, priority: 'high' }]
      },
      catalogSnapshot: { source: 'isolated_fixtures', productCount: 3, checks: [], findings: [] },
      browserResults: { driver: 'http_read_only_fallback', executed: true, summary: { passed: 1, failed: 0, warnings: 0, notRun: 1 }, checks: [] },
      openRouterStats: { requestsSent: 0, cacheHits: 0, fallbacksUsed: 1, errorsCount: 0, totalTokens: 0, errors: [{ at: '2026-01-01', message: 'Bearer sk-or-secret1234567890' }] }
    };

    const json = buildJsonReport(mockRun);
    expect(json.productionSafety.readOnlyEnforced).toBe(true);
    expect(json.productionSafety.mutationsExecuted).toBe(0);
    expect(json.openRouterUsage.errors[0].message).not.toContain('sk-or-secret1234567890');

    const html = buildHtmlReport(mockRun);
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('GRH-TEST-001');
  });
});
