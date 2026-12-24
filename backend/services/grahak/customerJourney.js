'use strict';

const { hashSeed, createPrng } = require('./personaGenerator');

const JOURNEY_STEPS = Object.freeze([
  { step: 1, key: 'landing', label: 'Opens Ganesh Trades website' },
  { step: 2, key: 'comprehension', label: 'Understands the business' },
  { step: 3, key: 'search', label: 'Searches for a product' },
  { step: 4, key: 'brands', label: 'Checks available brands' },
  { step: 5, key: 'price_compare', label: 'Compares prices' },
  { step: 6, key: 'quantity_check', label: 'Checks quantity options' },
  { step: 7, key: 'delivery_eval', label: 'Evaluates delivery' },
  { step: 8, key: 'trust_payment', label: 'Considers trust & payment' },
  { step: 9, key: 'decision', label: 'Decides whether to purchase' },
  { step: 10, key: 'feedback', label: 'Provides simulated feedback' }
]);

function clamp(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

function buildDeterministicPersonaEvaluation(persona, context = {}) {
  const rand = createPrng(`${persona.seed || 'grahak'}:${persona.customerId}:eval`);
  const jitter = (range = 8) => Math.round((rand() * 2 - 1) * range);

  const catalogStats = context.catalogStats || {};
  const hasProducts = (catalogStats.totalProducts || 0) > 0;
  const imageRatio = hasProducts ? (catalogStats.withImageCount / catalogStats.totalProducts) : 0.85;
  const inStockRatio = hasProducts ? (catalogStats.inStockCount / catalogStats.totalProducts) : 0.9;
  const browserOk = context.browserSummary?.homepageReachable !== false;

  const isMobile = persona.deviceType === 'mobile';
  const isBusiness = persona.segment === 'hotel' || persona.segment === 'pg' || persona.segment === 'wholesale';

  // Segment-grounded deterministic scores (explicitly labeled as simulated estimates)
  let navigationEase = (browserOk ? 76 : 45) + (isMobile ? -3 : 4) + jitter(7);
  let mobileExperience = (browserOk ? 73 : 42) + (isMobile ? -2 : 5) + jitter(8);
  let productDiscoverySuccess = inStockRatio > 0.5 && browserOk && rand() > 0.08;
  let pricingClarity = (persona.segment === 'retail' || persona.segment === 'family' ? 80 : 66) + jitter(7);
  // Reflect real CartContext fixed-pack wholesale preview mismatch for hotel/pg/wholesale
  if (isBusiness) pricingClarity -= 8;

  let deliveryConfidence = (persona.withinDefaultRadius ? 76 : 42) + jitter(8);
  let checkoutConfidence = (browserOk ? 74 : 44) - (persona.patienceLevel === 'low' ? 6 : 0) + jitter(8);
  if (persona.segment === 'wholesale') checkoutConfidence -= 5;

  if (!hasProducts) {
    navigationEase -= 4;
    pricingClarity -= 4;
  }
  if (imageRatio < 0.7) {
    checkoutConfidence -= 5;
  }

  navigationEase = clamp(navigationEase);
  mobileExperience = clamp(mobileExperience);
  pricingClarity = clamp(pricingClarity);
  deliveryConfidence = clamp(deliveryConfidence);
  checkoutConfidence = clamp(checkoutConfidence);

  const discoveryScore = productDiscoverySuccess ? clamp(78 + jitter(10)) : clamp(38 + jitter(10));
  const difficulty = discoveryScore >= 75 ? 'easy' : (discoveryScore >= 55 ? 'moderate' : 'difficult');

  const purchaseIntent = clamp(
    discoveryScore * 0.2 +
    pricingClarity * 0.25 +
    deliveryConfidence * 0.22 +
    checkoutConfidence * 0.2 +
    mobileExperience * 0.13
  );

  let decision = 'hesitant';
  if (!persona.withinDefaultRadius && purchaseIntent < 65) decision = 'would_abandon';
  else if (purchaseIntent >= 70 && productDiscoverySuccess) decision = 'would_purchase';
  else if (purchaseIntent < 52 || !productDiscoverySuccess) decision = 'would_abandon';

  const objections = [];
  if (!persona.withinDefaultRadius) {
    objections.push(`${persona.locality} (~${persona.distanceFromShopKm} km) is outside the default 15 km Pune delivery radius.`);
  }
  if (isBusiness) {
    objections.push('Cart preview can show retail price for fixed-pack items even though server applies wholesalePrice.');
  }
  if (persona.segment === 'wholesale') {
    objections.push('No dedicated wholesale/VIP customerType tier exists beyond hotel/pg_hostel.');
  }
  if (persona.segment === 'retail' || persona.segment === 'family') {
    objections.push('Delivery ETA and 5 km free-delivery threshold are not prominent next to product prices.');
  }
  if (imageRatio < 0.85 && objections.length < 3) {
    objections.push('Some catalog products lack high-clarity product images.');
  }
  if (persona.purchaseObjections?.[0] && objections.length < 3) {
    objections.push(persona.purchaseObjections[0]);
  }

  const recommendations = [];
  if (isBusiness) recommendations.push('Apply wholesalePrice consistently inside CartContext.jsx for fixed-pack hotel/pg_hostel items.');
  if (!persona.withinDefaultRadius) recommendations.push('Display delivery radius checker directly in header/homepage before users build a cart.');
  if (persona.segment === 'retail' || persona.segment === 'family') {
    recommendations.push('Show 250g/500g/1kg unit rate comparison and delivery ETA beside the Add to Cart button.');
  }
  if (persona.segment === 'wholesale') recommendations.push('Add bulk inquiry cue for orders exceeding the 100 kg loose-weight per-order cap.');
  if (recommendations.length < 2) recommendations.push('Highlight Khata eligibility and UPI/COD trust badges clearly on checkout preview.');

  const abandonmentReason = decision === 'would_abandon'
    ? (!persona.withinDefaultRadius
      ? `Outside default 15 km Pune delivery radius (${persona.locality})`
      : (!productDiscoverySuccess
        ? 'Could not quickly locate desired product/stock option'
        : objections[0] || 'Insufficient confidence in pricing or delivery details'))
    : null;

  const feedback = decision === 'would_purchase'
    ? `[Simulated] ${persona.segmentLabel} persona found ${persona.preferredProducts[0]} with acceptable pricing clarity (${pricingClarity}/100) and ${persona.withinDefaultRadius ? 'local Pune delivery fit' : 'pending delivery confirmation'}.`
    : decision === 'hesitant'
      ? `[Simulated] ${persona.segmentLabel} persona paused before checkout due to: ${objections[0] || 'missing delivery or bulk pricing cues'}.`
      : `[Simulated] ${persona.segmentLabel} persona abandoned journey: ${abandonmentReason}.`;

  return {
    customerId: persona.customerId,
    productDiscovery: {
      success: productDiscoverySuccess,
      difficulty,
      score: discoveryScore
    },
    pricingClarity,
    deliveryConfidence,
    checkoutConfidence,
    navigationEase,
    mobileExperience,
    purchaseIntent,
    decision,
    objections: Array.from(new Set(objections)).slice(0, 4),
    recommendations: Array.from(new Set(recommendations)).slice(0, 4),
    feedback,
    abandonmentReason,
    isSimulatedEstimate: true,
    evaluationSource: 'deterministic_offline',
    seedHash: hashSeed(`${persona.seed || 'grahak'}:${persona.customerId}`)
  };
}

function buildJourneyTrace(persona, evaluation) {
  const discoveryScore = evaluation.productDiscovery?.score ?? (evaluation.productDiscovery?.success ? 78 : 40);
  const stepScores = {
    landing: evaluation.navigationEase,
    comprehension: Math.round((evaluation.navigationEase + evaluation.mobileExperience) / 2),
    search: discoveryScore,
    brands: Math.max(35, discoveryScore - 6),
    price_compare: evaluation.pricingClarity,
    quantity_check: persona.segment === 'retail' ? Math.min(100, evaluation.pricingClarity + 4) : evaluation.pricingClarity,
    delivery_eval: evaluation.deliveryConfidence,
    trust_payment: evaluation.checkoutConfidence,
    decision: evaluation.purchaseIntent,
    feedback: evaluation.purchaseIntent
  };

  let droppedAtStep = null;
  if (evaluation.decision === 'would_abandon') {
    if (!evaluation.productDiscovery?.success) droppedAtStep = 3;
    else if (!persona.withinDefaultRadius || evaluation.deliveryConfidence < 50) droppedAtStep = 7;
    else if (evaluation.pricingClarity < 55) droppedAtStep = 5;
    else droppedAtStep = 9;
  }

  return JOURNEY_STEPS.map(def => {
    const score = clamp(stepScores[def.key] ?? 60);
    let status = 'completed';
    if (droppedAtStep && def.step === droppedAtStep) status = 'dropped';
    else if (droppedAtStep && def.step > droppedAtStep) status = 'skipped';
    else if (score < 58) status = 'friction';

    return {
      step: def.step,
      key: def.key,
      label: def.label,
      score,
      status
    };
  });
}

module.exports = {
  JOURNEY_STEPS,
  buildDeterministicPersonaEvaluation,
  buildJourneyTrace
};
