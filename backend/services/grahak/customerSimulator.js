'use strict';

const { generatePersonas, getSegmentSummary } = require('./personaGenerator');
const { OpenRouterProvider } = require('./openRouterProvider');
const { CatalogReader } = require('./catalogReader');
const { BrowserTestService } = require('./browserTestService');
const { buildDeterministicPersonaEvaluation, buildJourneyTrace } = require('./customerJourney');
const { assertReadOnlyOperation, getSafetyConfig } = require('./safetyGuard');

const DEFAULT_BATCH_SIZE = 10;

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

class CustomerSimulator {
  constructor(options = {}) {
    this.openRouter = options.openRouter || new OpenRouterProvider();
    this.catalogReader = options.catalogReader || new CatalogReader();
    this.browserTester = options.browserTester || new BrowserTestService();
    this.batchSize = Math.max(1, Math.min(20, options.batchSize || DEFAULT_BATCH_SIZE));
  }

  async waitIfPaused(control) {
    while (control?.isPaused?.() && !control?.isCancelled?.()) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }

  async runSimulation(config = {}, control = {}) {
    // Central safety assertion before doing anything
    assertReadOnlyOperation('grahak_read_only_simulation', { source: 'CustomerSimulator' });

    const safety = getSafetyConfig();
    const limit = Math.max(1, Math.min(safety.simulationLimit, config.personaLimit || 100));
    const maxConcurrency = Math.max(1, Math.min(5, config.concurrency || safety.maxConcurrency));
    const mode = config.mode || 'auto';
    const seed = config.seed || 'ganesh-trades-2026';

    this.openRouter.resetStats();

    // 1. Generate exact seeded personas (never creates real DB user accounts)
    const personas = generatePersonas({ seed, limit, segments: config.segments });
    const segmentSummary = getSegmentSummary(personas);

    if (typeof control.onProgress === 'function') {
      await control.onProgress({
        stage: 'personas_generated',
        completed: 0,
        total: personas.length,
        personas,
        segmentSummary
      });
    }

    // 2. Read catalog & execute business-rule checks (cached, read-only)
    const catalogSnapshot = await this.catalogReader.readCatalogSnapshot(config.apiBaseUrl, {
      mode,
      allowLocalhost: config.allowLocalhost
    });

    if (control?.isCancelled?.()) {
      return { status: 'cancelled', personas, results: [], catalogSnapshot, browserResults: null, segmentSummary, openRouterStats: this.openRouter.getStats() };
    }

    // 3. Execute read-only website/browser checks
    let browserResults = null;
    if (config.includeBrowserChecks !== false) {
      browserResults = await this.browserTester.runBrowserTests(config.targetUrl, config.apiBaseUrl, {
        mode,
        runId: config.runId,
        allowLocalhost: config.allowLocalhost
      });
    } else {
      browserResults = {
        driver: 'skipped_by_config',
        executed: false,
        homepageReachable: true,
        checks: [],
        consoleErrors: [],
        failedRequests: [],
        brokenLinks: [],
        screenshots: [],
        timings: [],
        mobileIssues: [],
        summary: { passed: 0, failed: 0, warnings: 0, notRun: 1, avgLatencyMs: 0, homepageReachable: true, playwrightAvailable: false }
      };
    }

    if (control?.isCancelled?.()) {
      return { status: 'cancelled', personas, results: [], catalogSnapshot, browserResults, segmentSummary, openRouterStats: this.openRouter.getStats() };
    }

    // 4. Simulate batched customer journeys with bounded concurrency
    const batches = chunkArray(personas, this.batchSize);
    const results = new Array(personas.length);
    const indexById = new Map(personas.map((p, idx) => [p.customerId, idx]));
    let completedCount = 0;
    let nextBatchIdx = 0;

    const siteSnapshotForAi = {
      productCount: catalogSnapshot.productCount,
      sampleProducts: catalogSnapshot.catalogStats?.sampleProducts || [],
      deliveryRadiusKm: catalogSnapshot.settings?.deliveryRadiusKm ?? 15,
      freeDeliveryWithinKm: catalogSnapshot.settings?.freeDeliveryWithinKm ?? 5,
      pricingFindings: catalogSnapshot.findings || [],
      browserSummary: browserResults.summary || {}
    };

    const runWorker = async () => {
      while (nextBatchIdx < batches.length) {
        if (control?.isCancelled?.()) return;
        await this.waitIfPaused(control);
        if (control?.isCancelled?.()) return;

        const batchIdx = nextBatchIdx;
        nextBatchIdx += 1;
        const batch = batches[batchIdx];
        if (!batch || batch.length === 0) return;

        const aiOutcome = await this.openRouter.evaluateBatch(batch, siteSnapshotForAi, {
          mode,
          signal: control?.signal
        });

        if (aiOutcome.source === 'cancelled' || control?.isCancelled?.()) {
          return;
        }

        for (const persona of batch) {
          const aiResult = aiOutcome.resultsMap?.get(persona.customerId);
          const deterministicFallback = buildDeterministicPersonaEvaluation(persona, {
            catalogStats: catalogSnapshot.catalogStats,
            browserSummary: browserResults.summary
          });

          const evaluation = aiResult
            ? {
                ...deterministicFallback,
                ...aiResult,
                productDiscovery: {
                  ...deterministicFallback.productDiscovery,
                  ...aiResult.productDiscovery,
                  score: aiResult.productDiscovery?.difficulty === 'easy'
                    ? 84
                    : (aiResult.productDiscovery?.difficulty === 'moderate' ? 66 : 42)
                },
                evaluationSource: aiOutcome.source,
                modelUsed: aiOutcome.model || null
              }
            : {
                ...deterministicFallback,
                evaluationSource: 'deterministic_offline',
                fallbackReason: aiOutcome.reason || null
              };

          const journey = buildJourneyTrace(persona, evaluation);
          const combined = {
            customerId: persona.customerId,
            name: persona.name,
            segment: persona.segment,
            segmentLabel: persona.segmentLabel,
            mappedCustomerType: persona.mappedCustomerType,
            deviceType: persona.deviceType,
            locality: persona.locality,
            distanceFromShopKm: persona.distanceFromShopKm,
            withinDefaultRadius: persona.withinDefaultRadius,
            budget: persona.budget,
            preferredProducts: persona.preferredProducts,
            quantityPreferences: persona.quantityPreferences,
            ...evaluation,
            journey,
            isSimulatedEstimate: true
          };

          const idx = indexById.get(persona.customerId);
          results[idx] = combined;
          completedCount += 1;
        }

        if (typeof control.onProgress === 'function') {
          await control.onProgress({
            stage: 'simulating',
            completed: completedCount,
            total: personas.length,
            batchCompleted: batchIdx + 1,
            totalBatches: batches.length
          });
        }
      }
    };

    const workerCount = Math.min(maxConcurrency, Math.max(1, batches.length));
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    const finalizedResults = results.filter(Boolean);
    const status = control?.isCancelled?.() ? 'cancelled' : 'completed';

    // Update persona summary fields with simulated decision (in-memory only)
    const resultMap = new Map(finalizedResults.map(r => [r.customerId, r]));
    const updatedPersonas = personas.map(p => {
      const r = resultMap.get(p.customerId);
      return r
        ? { ...p, purchaseDecision: r.decision, abandonmentReason: r.abandonmentReason }
        : p;
    });

    return {
      status,
      personas: updatedPersonas,
      results: finalizedResults,
      segmentSummary,
      catalogSnapshot: {
        source: catalogSnapshot.source,
        apiBaseUrl: catalogSnapshot.apiBaseUrl,
        fetchedAt: catalogSnapshot.fetchedAt,
        productCount: catalogSnapshot.productCount,
        settings: catalogSnapshot.settings,
        checks: catalogSnapshot.checks,
        findings: catalogSnapshot.findings,
        catalogStats: catalogSnapshot.catalogStats,
        fetchError: catalogSnapshot.fetchError
      },
      browserResults,
      openRouterStats: this.openRouter.getStats()
    };
  }
}

module.exports = {
  DEFAULT_BATCH_SIZE,
  chunkArray,
  CustomerSimulator
};
