'use strict';

const {
  OpenRouterProvider,
  extractJsonObject,
  validateBatchResponse
} = require('../../services/grahak/openRouterProvider');
const { generatePersonas } = require('../../services/grahak/personaGenerator');

describe('GRAHAK AI openRouterProvider', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test('extracts JSON from plain text and markdown fences and validates fields', () => {
    expect(extractJsonObject('{"results":[{"customerId":"GRAHAK-001"}]}').results).toHaveLength(1);
    expect(extractJsonObject('```json\n{"results":[{"customerId":"GRAHAK-002","pricingClarity":150}]}\n```').results).toHaveLength(1);
    expect(extractJsonObject('not valid json at all')).toBeNull();

    const validated = validateBatchResponse(
      { results: [{ customerId: 'GRAHAK-001', pricingClarity: 145, decision: 'invalid_decision', productDiscovery: { success: true, difficulty: 'easy' } }] },
      ['GRAHAK-001']
    );
    expect(validated.get('GRAHAK-001').pricingClarity).toBe(100);
    expect(validated.get('GRAHAK-001').decision).toBe('hesitant');
  });

  test('uses deterministic offline fallback when OPENROUTER_API_KEY is missing', async () => {
    delete process.env.OPENROUTER_API_KEY;
    process.env.GRAHAK_AI_PROVIDER = 'openrouter';

    const provider = new OpenRouterProvider({ fetchFn: jest.fn() });
    const availability = provider.checkModelAvailability();
    expect(availability.configured).toBe(false);
    expect(availability.fallbackMode).toBe('deterministic_offline');

    const personas = generatePersonas({ seed: 's1', limit: 2 });
    const outcome = await provider.evaluateBatch(personas, {}, { mode: 'auto' });
    expect(outcome.source).toBe('offline_fallback');
    expect(outcome.resultsMap).toBeNull();
    expect(provider.getStats().fallbacksUsed).toBe(2);
  });

  test('calls OpenRouter mock, tracks tokens, caches repeat batch, and handles errors safely', async () => {
    process.env.GRAHAK_AI_PROVIDER = 'openrouter';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-secret-do-not-leak';
    process.env.OPENROUTER_MODEL = 'openrouter/free';

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        model: 'openrouter/free-test',
        usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
        choices: [{
          message: {
            content: JSON.stringify({
              results: [{
                customerId: 'GRAHAK-001',
                productDiscovery: { success: true, difficulty: 'easy' },
                pricingClarity: 88,
                deliveryConfidence: 76,
                checkoutConfidence: 82,
                navigationEase: 85,
                mobileExperience: 80,
                purchaseIntent: 81,
                decision: 'would_purchase',
                objections: ['Delivery ETA not next to price'],
                recommendations: ['Show ETA badge'],
                feedback: 'Clear staples pricing.'
              }]
            })
          }
        }]
      })
    });

    const provider = new OpenRouterProvider({ fetchFn: mockFetch });
    const personas = generatePersonas({ seed: 'cache-seed', limit: 1 });

    const first = await provider.evaluateBatch(personas, { productCount: 10 }, { mode: 'auto' });
    expect(first.source).toBe('openrouter');
    expect(first.resultsMap.get('GRAHAK-001').pricingClarity).toBe(88);

    const second = await provider.evaluateBatch(personas, { productCount: 10 }, { mode: 'auto' });
    expect(second.source).toBe('openrouter_cache');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const stats = provider.getStats();
    expect(stats.requestsSent).toBe(1);
    expect(stats.cacheHits).toBe(1);
    expect(stats.totalTokens).toBe(200);

    // Ensure auth failure falls back without exposing key
    const failFetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const failProvider = new OpenRouterProvider({ fetchFn: failFetch });
    const failOut = await failProvider.evaluateBatch(personas, {}, { mode: 'auto' });
    expect(failOut.source).toBe('offline_fallback');
    expect(JSON.stringify(failProvider.getStats())).not.toContain('sk-or-test-secret-do-not-leak');
  });
});
