'use strict';

const { generatePersonas, getSegmentSummary } = require('../../services/grahak/personaGenerator');

describe('GRAHAK AI personaGenerator', () => {
  test('generates exactly 100 unique personas with 20 per segment', () => {
    const personas = generatePersonas({ seed: 'ganesh-trades-2026', limit: 100 });
    expect(personas).toHaveLength(100);

    const ids = new Set(personas.map(p => p.customerId));
    const names = new Set(personas.map(p => p.name));
    expect(ids.size).toBe(100);
    expect(names.size).toBe(100);

    const summary = getSegmentSummary(personas);
    expect(summary).toHaveLength(5);
    for (const seg of summary) {
      expect(seg.count).toBe(20);
    }

    const byKey = Object.fromEntries(summary.map(s => [s.key, s]));
    expect(byKey.retail.mappedCustomerType).toBe('public');
    expect(byKey.family.mappedCustomerType).toBe('public');
    expect(byKey.hotel.mappedCustomerType).toBe('hotel');
    expect(byKey.pg.mappedCustomerType).toBe('pg_hostel');
    expect(byKey.wholesale.mappedCustomerType).toBe('hotel');
  });

  test('is strictly reproducible with identical seed and marks synthetic status', () => {
    const runA = generatePersonas({ seed: 'fixed-seed-42', limit: 100 });
    const runB = generatePersonas({ seed: 'fixed-seed-42', limit: 100 });
    const runC = generatePersonas({ seed: 'other-seed-99', limit: 100 });

    expect(runA).toEqual(runB);
    expect(runA[0].name).not.toBe(runC[0].name);

    for (const p of runA) {
      expect(p.isSimulated).toBe(true);
      expect(p.realAccountCreated).toBe(false);
      expect(p.budget).toBeGreaterThan(0);
      expect(p.preferredProducts.length).toBeGreaterThan(0);
      expect(p.quantityPreferences.length).toBeGreaterThan(0);
      expect(p.shoppingObjective).toBeTruthy();
      expect(p.deliveryExpectations).toBeTruthy();
      expect(p.purchaseMotivation).toBeTruthy();
      expect(p.purchaseObjections.length).toBeGreaterThan(0);
      expect(p.expectedExperience).toBeTruthy();
    }
  });
});
