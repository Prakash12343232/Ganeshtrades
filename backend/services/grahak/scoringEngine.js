'use strict';

const { ALLOWED_SEGMENTS } = require('./safetyGuard');
const { SEGMENT_DEFINITIONS } = require('./personaGenerator');

const DEFAULT_WEIGHTS = Object.freeze({
  productDiscovery: 0.16,
  pricingClarity: 0.18,
  mobileExperience: 0.12,
  navigation: 0.12,
  deliveryInfo: 0.14,
  checkoutUsability: 0.14,
  customerConfidence: 0.14
});

const WEIGHT_LABELS = Object.freeze({
  productDiscovery: 'Product Discovery',
  pricingClarity: 'Pricing Clarity',
  mobileExperience: 'Mobile Experience',
  navigation: 'Navigation',
  deliveryInfo: 'Delivery Information',
  checkoutUsability: 'Checkout Usability',
  customerConfidence: 'Customer Confidence'
});

function normalizeWeights(customWeights = {}) {
  const merged = { ...DEFAULT_WEIGHTS };
  if (customWeights && typeof customWeights === 'object') {
    for (const key of Object.keys(DEFAULT_WEIGHTS)) {
      const val = Number(customWeights[key]);
      if (Number.isFinite(val) && val >= 0) {
        merged[key] = val;
      }
    }
  }
  const sum = Object.values(merged).reduce((acc, v) => acc + v, 0);
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  const normalized = {};
  for (const [k, v] of Object.entries(merged)) {
    normalized[k] = Math.round((v / sum) * 10000) / 10000;
  }
  return normalized;
}

function avg(values) {
  if (!values || values.length === 0) return 0;
  const valid = values.map(Number).filter(Number.isFinite);
  if (valid.length === 0) return 0;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}

function computePersonaScores(result, weights = DEFAULT_WEIGHTS) {
  const productDiscovery = Number.isFinite(result.productDiscovery?.score)
    ? result.productDiscovery.score
    : (result.productDiscovery?.success ? 78 : 38);
  const pricingClarity = Number(result.pricingClarity) || 0;
  const mobileExperience = Number(result.mobileExperience) || 0;
  const navigation = Number(result.navigationEase) || 0;
  const deliveryInfo = Number(result.deliveryConfidence) || 0;
  const checkoutUsability = Number(result.checkoutConfidence) || 0;
  const customerConfidence = Math.round((pricingClarity + deliveryInfo + checkoutUsability) / 3);
  const simulatedPurchaseIntention = Number(result.purchaseIntent) || 0;

  const overallUx = Math.round(
    (productDiscovery * weights.productDiscovery +
      pricingClarity * weights.pricingClarity +
      mobileExperience * weights.mobileExperience +
      navigation * weights.navigation +
      deliveryInfo * weights.deliveryInfo +
      checkoutUsability * weights.checkoutUsability +
      customerConfidence * weights.customerConfidence) * 10
  ) / 10;

  return {
    overallUx,
    productDiscovery,
    pricingClarity,
    mobileExperience,
    navigation,
    deliveryInfo,
    checkoutUsability,
    customerConfidence,
    simulatedPurchaseIntention
  };
}

function aggregateObjections(results = []) {
  const counts = new Map();
  for (const r of results) {
    for (const obj of (r.objections || [])) {
      const clean = String(obj || '').trim();
      if (!clean) continue;
      counts.set(clean, (counts.get(clean) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([text, count]) => ({
      text,
      count,
      percentage: results.length > 0 ? Math.round((count / results.length) * 1000) / 10 : 0
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);
}

function aggregateRecommendations(results = []) {
  const counts = new Map();
  for (const r of results) {
    for (const rec of (r.recommendations || [])) {
      const clean = String(rec || '').trim();
      if (!clean) continue;
      counts.set(clean, (counts.get(clean) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([text, count]) => ({
      text,
      count,
      priority: count >= 30 ? 'high' : (count >= 12 ? 'medium' : 'low')
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}

function calculateScores(results = [], options = {}) {
  const weights = normalizeWeights(options.weights);
  const businessChecks = Array.isArray(options.businessChecks) ? options.businessChecks : [];
  const browserChecks = Array.isArray(options.browserChecks) ? options.browserChecks : [];

  const personaScores = results.map(r => ({
    customerId: r.customerId,
    segment: r.segment,
    decision: r.decision,
    ...computePersonaScores(r, weights)
  }));

  const overall = {
    overallUxScore: avg(personaScores.map(p => p.overallUx)),
    productDiscoveryScore: avg(personaScores.map(p => p.productDiscovery)),
    pricingClarityScore: avg(personaScores.map(p => p.pricingClarity)),
    mobileExperienceScore: avg(personaScores.map(p => p.mobileExperience)),
    navigationScore: avg(personaScores.map(p => p.navigation)),
    deliveryInfoScore: avg(personaScores.map(p => p.deliveryInfo)),
    checkoutUsabilityScore: avg(personaScores.map(p => p.checkoutUsability)),
    customerConfidenceScore: avg(personaScores.map(p => p.customerConfidence)),
    simulatedPurchaseIntention: avg(personaScores.map(p => p.simulatedPurchaseIntention)),
    isSimulatedEstimate: true,
    disclaimer: 'All persona scores and simulated purchase intention are AI/deterministic estimates, not verified real visitor conversion rates.'
  };

  const decisions = {
    would_purchase: results.filter(r => r.decision === 'would_purchase').length,
    hesitant: results.filter(r => r.decision === 'hesitant').length,
    would_abandon: results.filter(r => r.decision === 'would_abandon').length
  };

  const segmentScores = ALLOWED_SEGMENTS.map(segKey => {
    const segRows = personaScores.filter(p => p.segment === segKey);
    const segResults = results.filter(r => r.segment === segKey);
    return {
      segment: segKey,
      label: SEGMENT_DEFINITIONS[segKey]?.label || segKey,
      count: segRows.length,
      overallUxScore: avg(segRows.map(p => p.overallUx)),
      productDiscoveryScore: avg(segRows.map(p => p.productDiscovery)),
      pricingClarityScore: avg(segRows.map(p => p.pricingClarity)),
      mobileExperienceScore: avg(segRows.map(p => p.mobileExperience)),
      navigationScore: avg(segRows.map(p => p.navigation)),
      deliveryInfoScore: avg(segRows.map(p => p.deliveryInfo)),
      checkoutUsabilityScore: avg(segRows.map(p => p.checkoutUsability)),
      customerConfidenceScore: avg(segRows.map(p => p.customerConfidence)),
      simulatedPurchaseIntention: avg(segRows.map(p => p.simulatedPurchaseIntention)),
      wouldPurchaseCount: segResults.filter(r => r.decision === 'would_purchase').length,
      hesitantCount: segResults.filter(r => r.decision === 'hesitant').length,
      wouldAbandonCount: segResults.filter(r => r.decision === 'would_abandon').length,
      topObjection: aggregateObjections(segResults)[0]?.text || null
    };
  }).filter(s => s.count > 0);

  const criticalIssues = [];
  for (const check of [...businessChecks, ...browserChecks]) {
    if (check.status === 'failed' || (check.status === 'warning' && (check.severity === 'high' || check.severity === 'critical'))) {
      criticalIssues.push({
        id: check.id,
        area: check.area,
        title: check.title,
        status: check.status,
        severity: check.severity || 'high',
        details: check.note || check.details || ''
      });
    }
  }

  return {
    weights,
    weightLabels: WEIGHT_LABELS,
    formulaDocumentation: 'overallUxScore = Σ(dimensionScore × normalizedWeight); customerConfidence = mean(pricingClarity, deliveryInfo, checkoutUsability); simulatedPurchaseIntention is reported separately and NEVER represents live conversion rate.',
    overall,
    decisions,
    segmentScores,
    personaScores,
    commonObjections: aggregateObjections(results),
    improvementOpportunities: aggregateRecommendations(results),
    criticalIssues
  };
}

function compareRuns(currentRun, previousRun) {
  if (!currentRun?.scores?.overall || !previousRun?.scores?.overall) {
    return null;
  }
  const metrics = [
    'overallUxScore',
    'productDiscoveryScore',
    'pricingClarityScore',
    'mobileExperienceScore',
    'navigationScore',
    'deliveryInfoScore',
    'checkoutUsabilityScore',
    'customerConfidenceScore',
    'simulatedPurchaseIntention'
  ];
  const deltas = {};
  for (const key of metrics) {
    const curr = Number(currentRun.scores.overall[key]) || 0;
    const prev = Number(previousRun.scores.overall[key]) || 0;
    deltas[key] = {
      previous: prev,
      current: curr,
      delta: Math.round((curr - prev) * 10) / 10
    };
  }
  return {
    previousRunId: previousRun.runId || String(previousRun._id || ''),
    currentRunId: currentRun.runId || String(currentRun._id || ''),
    previousCreatedAt: previousRun.createdAt || null,
    currentCreatedAt: currentRun.createdAt || null,
    deltas
  };
}

module.exports = {
  DEFAULT_WEIGHTS,
  WEIGHT_LABELS,
  normalizeWeights,
  computePersonaScores,
  aggregateObjections,
  aggregateRecommendations,
  calculateScores,
  compareRuns
};
