'use strict';

const {
  calculateScores,
  normalizeWeights,
  compareRuns
} = require('../../services/grahak/scoringEngine');

describe('GRAHAK AI scoringEngine', () => {
  test('normalizes custom weights to sum to ~1', () => {
    const weights = normalizeWeights({ pricingClarity: 50, deliveryInfo: 50, productDiscovery: 0, mobileExperience: 0, navigation: 0, checkoutUsability: 0, customerConfidence: 0 });
    const sum = Object.values(weights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 3);
    expect(weights.pricingClarity).toBeCloseTo(0.5, 3);
  });

  test('computes overall, segment, persona scores, objections, and comparison deltas', () => {
    const results = [
      {
        customerId: 'GRAHAK-001',
        segment: 'retail',
        productDiscovery: { success: true, difficulty: 'easy', score: 85 },
        pricingClarity: 90,
        deliveryConfidence: 80,
        checkoutConfidence: 78,
        navigationEase: 84,
        mobileExperience: 82,
        purchaseIntent: 83,
        decision: 'would_purchase',
        objections: ['Delivery ETA missing near price'],
        recommendations: ['Show delivery ETA']
      },
      {
        customerId: 'GRAHAK-002',
        segment: 'hotel',
        productDiscovery: { success: true, difficulty: 'moderate', score: 65 },
        pricingClarity: 58,
        deliveryConfidence: 60,
        checkoutConfidence: 62,
        navigationEase: 70,
        mobileExperience: 68,
        purchaseIntent: 61,
        decision: 'hesitant',
        objections: ['Delivery ETA missing near price', 'Wholesale mismatch in cart'],
        recommendations: ['Fix CartContext wholesale preview']
      }
    ];

    const scores = calculateScores(results, {
      businessChecks: [{ id: 'BR-003', area: 'cart_display_parity', title: 'Cart parity', status: 'warning', severity: 'high', note: 'Mismatch' }]
    });

    expect(scores.overall.isSimulatedEstimate).toBe(true);
    expect(scores.overall.overallUxScore).toBeGreaterThan(0);
    expect(scores.decisions.would_purchase).toBe(1);
    expect(scores.decisions.hesitant).toBe(1);
    expect(scores.segmentScores).toHaveLength(2);
    expect(scores.commonObjections[0].count).toBe(2);
    expect(scores.criticalIssues).toHaveLength(1);

    const diff = compareRuns(
      { runId: 'GRH-2', scores: { overall: { overallUxScore: 80, pricingClarityScore: 82 } } },
      { runId: 'GRH-1', scores: { overall: { overallUxScore: 74.5, pricingClarityScore: 80 } } }
    );
    expect(diff.deltas.overallUxScore.delta).toBe(5.5);
    expect(diff.deltas.pricingClarityScore.delta).toBe(2);
  });
});
