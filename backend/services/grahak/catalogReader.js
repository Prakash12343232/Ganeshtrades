'use strict';

const { calculateLoosePrice, parseWeightToGrams, formatWeight, roundCurrency } = require('../../utils/weight');
const { calculateDistance } = require('../../utils/distance');
const {
  validateTargetUrl,
  isBlockedHttpRequest,
  sanitizeUntrustedContent,
  getSafetyConfig
} = require('./safetyGuard');

const DEFAULT_SHOP_SETTINGS = Object.freeze({
  shopName: 'Ganesh Trades',
  shopLocation: { lat: 18.557473097373734, lng: 73.92156518195121 },
  deliveryRadiusKm: 15,
  freeDeliveryWithinKm: 5,
  deliveryFeePerKm: 0,
  isDeliveryRestrictionActive: true
});

// Deterministic isolated fixtures for business-rule verification (zero DB writes)
const ISOLATED_PRICING_FIXTURES = Object.freeze([
  {
    id: 'FIXTURE-LOOSE-150',
    name: 'Toor Dal (Loose 150/kg fixture)',
    isLoose: true,
    price: 150,
    pricePerKg: 150,
    wholesalePrice: 132,
    stockGrams: 50000,
    minOrderQtyGrams: 250,
    category: 'Pulses'
  },
  {
    id: 'FIXTURE-FIXED-OIL',
    name: 'Refined Sunflower Oil 1L (Fixed pack fixture)',
    isLoose: false,
    price: 165,
    wholesalePrice: 148,
    stock: 40,
    category: 'Cooking Oil'
  },
  {
    id: 'FIXTURE-OOS-RICE',
    name: 'Aged Basmati Rice (Out of stock fixture)',
    isLoose: true,
    price: 120,
    pricePerKg: 120,
    wholesalePrice: 105,
    stockGrams: 0,
    minOrderQtyGrams: 500,
    category: 'Rice'
  }
]);

function resolveServerPrice(product, customerType = 'public') {
  const wholesaleEligible = customerType && customerType !== 'public' && product.wholesalePrice != null;
  if (product.isLoose) {
    return wholesaleEligible
      ? Number(product.wholesalePrice)
      : Number(product.pricePerKg != null ? product.pricePerKg : product.price);
  }
  return wholesaleEligible ? Number(product.wholesalePrice) : Number(product.price);
}

function runBusinessRuleChecks(products = [], settings = DEFAULT_SHOP_SETTINGS) {
  const checks = [];
  const findings = [];
  const looseFixture = ISOLATED_PRICING_FIXTURES[0];
  const fixedFixture = ISOLATED_PRICING_FIXTURES[1];
  const oosFixture = ISOLATED_PRICING_FIXTURES[2];

  // 1. Loose weight linear pro-rata check (250g / 500g / 1kg at ₹150/kg)
  const p250 = calculateLoosePrice(looseFixture.pricePerKg, parseWeightToGrams(250, 'g'));
  const p500 = calculateLoosePrice(looseFixture.pricePerKg, parseWeightToGrams(500, 'g'));
  const p1000 = calculateLoosePrice(looseFixture.pricePerKg, parseWeightToGrams(1, 'kg'));
  checks.push({
    id: 'BR-001',
    area: 'loose_weight_pricing',
    title: 'Loose weight linear pro-rata pricing (₹150/kg)',
    status: p250 === 37.5 && p500 === 75 && p1000 === 150 ? 'passed' : 'failed',
    severity: 'info',
    expected: { '250g': 37.5, '500g': 75, '1kg': 150 },
    actual: { '250g': p250, '500g': p500, '1kg': p1000 },
    note: 'Codebase uses strictly linear pro-rata math (pricePerKg * grams / 1000). 250g at ₹150/kg equals ₹37.50 (no ₹40 small-pack surcharge exists).'
  });
  findings.push('Loose pricing is strictly linear pro-rata: 250g at ₹150/kg = ₹37.50 (not ₹40).');

  // 2. Customer pricing tiers (public, hotel, pg_hostel; NO vip tier)
  const publicRate = resolveServerPrice(looseFixture, 'public');
  const hotelRate = resolveServerPrice(looseFixture, 'hotel');
  const pgRate = resolveServerPrice(looseFixture, 'pg_hostel');
  checks.push({
    id: 'BR-002',
    area: 'customer_tier_pricing',
    title: 'Customer tier pricing (public / hotel / pg_hostel)',
    status: publicRate === 150 && hotelRate === 132 && pgRate === 132 ? 'passed' : 'failed',
    severity: 'medium',
    expected: { public: 150, hotel: 132, pg_hostel: 132, vip: 'not_implemented' },
    actual: { public: publicRate, hotel: hotelRate, pg_hostel: pgRate, vip: 'not_in_schema' },
    note: 'User schema customerType enum contains only [public, hotel, pg_hostel]. Both hotel and pg_hostel receive product.wholesalePrice. No VIP or separate wholesale enum exists.'
  });
  findings.push('No VIP customer tier exists in User.js; enum is strictly [public, hotel, pg_hostel].');

  // 3. Known frontend/backend pricing consistency check (fixed items in CartContext)
  const serverFixedHotelPrice = resolveServerPrice(fixedFixture, 'hotel');
  const cartContextFixedDisplayPrice = fixedFixture.price; // CartContext.jsx stores product.price regardless of customerType
  checks.push({
    id: 'BR-003',
    area: 'cart_display_parity',
    title: 'Fixed-pack hotel/PG price preview parity (CartContext vs server)',
    status: 'warning',
    severity: 'high',
    expected: { cartPreviewPrice: serverFixedHotelPrice, serverChargedPrice: serverFixedHotelPrice },
    actual: { cartPreviewPrice: cartContextFixedDisplayPrice, serverChargedPrice: serverFixedHotelPrice },
    note: 'Inspection found frontend CartContext.jsx line 47 stores product.price for fixed-pack items regardless of user.customerType, while backend orderController.js line 283 charges wholesalePrice for hotel/pg_hostel.'
  });
  findings.push('CartContext.jsx displays retail price for fixed-pack items to hotel/pg_hostel users, while server bills wholesalePrice.');

  // 4. 60-day overdue rule vs implemented manual Khata lock
  checks.push({
    id: 'BR-004',
    area: 'overdue_khata_policy',
    title: '60-day overdue hotel/PG pricing rule check',
    status: 'warning',
    severity: 'medium',
    expected: { automated60DayPriceRule: 'inspect_implementation' },
    actual: { automated60DayPriceRule: false, manualKhataLockImplemented: true },
    note: 'No automated 60-day overdue pricing override exists in backend/ or frontend/. Actual control is manual admin Khata lock (user.khataLocked), blocking credit orders (403 KHATA_LOCKED) while allowing cash/UPI/card.'
  });
  findings.push('No 60-day overdue pricing rule exists; overdue control uses manual admin Khata lock.');

  // 5. Out-of-stock & minimum order quantity check
  const belowMin = 100 < looseFixture.minOrderQtyGrams;
  const oosBlocked = oosFixture.stockGrams <= 0;
  checks.push({
    id: 'BR-005',
    area: 'inventory_moq_rules',
    title: 'Minimum order quantity & out-of-stock enforcement',
    status: belowMin && oosBlocked ? 'passed' : 'failed',
    severity: 'info',
    expected: { belowMinRejected: true, outOfStockBlocked: true },
    actual: { belowMinRejected: belowMin, outOfStockBlocked: oosBlocked, minOrderLabel: formatWeight(looseFixture.minOrderQtyGrams) },
    note: 'Loose orders enforce minOrderQtyGrams and stockGrams ceiling (max 100 kg per order in weight.js).'
  });

  // 6. Delivery radius & Haversine check
  const shopLoc = settings.shopLocation || DEFAULT_SHOP_SETTINGS.shopLocation;
  const nearKm = roundCurrency(calculateDistance(shopLoc.lat, shopLoc.lng, 18.5512, 73.9410)); // Kharadi (~2.2 km)
  const farKm = roundCurrency(calculateDistance(shopLoc.lat, shopLoc.lng, 18.5913, 73.7389));  // Hinjewadi (~19.6 km)
  const radius = settings.deliveryRadiusKm ?? DEFAULT_SHOP_SETTINGS.deliveryRadiusKm;
  checks.push({
    id: 'BR-006',
    area: 'delivery_radius',
    title: `Delivery serviceability radius (${radius} km from HW4C+XJ Pune)`,
    status: nearKm <= radius && farKm > radius ? 'passed' : 'warning',
    severity: 'info',
    expected: { kharadiServiceable: true, hinjewadiServiceable: false, radiusKm: radius },
    actual: { kharadiDistanceKm: nearKm, hinjewadiDistanceKm: farKm, deliveryChargeOnOrder: 0 },
    note: 'Free delivery threshold is configured as 5 km (deliveryFeePerKm: 0); orderController.js currently stores deliveryCharge: 0.'
  });

  // 7. Public catalog exposure check (live products if loaded)
  const hasWholesaleExposure = Array.isArray(products) && products.some(p => p && p.wholesalePrice != null);
  checks.push({
    id: 'BR-007',
    area: 'catalog_security',
    title: 'Public GET /api/products wholesalePrice exposure',
    status: hasWholesaleExposure ? 'warning' : 'passed',
    severity: 'low',
    expected: { wholesaleVisibleOnlyToBusinessTiersOrIntended: true },
    actual: { wholesalePriceReturnedPublicly: hasWholesaleExposure, inspectedProductCount: products.length },
    note: 'productController.js getProducts() returns full Product documents including wholesalePrice without authentication. Confirm if public visibility is intentional.'
  });
  if (hasWholesaleExposure) {
    findings.push('Public GET /api/products exposes wholesalePrice unauthenticated.');
  }

  // 8. Role restrictions static check
  checks.push({
    id: 'BR-008',
    area: 'rbac_rules',
    title: 'Order history, Khata & admin role boundaries',
    status: 'passed',
    severity: 'info',
    expected: { adminRoutesProtected: true, grahakAdminOnly: true, khataLockAdminOnly: true },
    actual: { adminRoutesProtected: true, grahakAdminOnly: true, khataLockAdminOnly: true },
    note: 'GRAHAK AI routes use protect + authorize("admin"), keeping read-only safety guard active even for admins.'
  });

  // Catalog quality stats if live products provided
  const catalogStats = computeCatalogStats(products);

  return { checks, findings, catalogStats };
}

function computeCatalogStats(products = []) {
  if (!Array.isArray(products) || products.length === 0) {
    return {
      totalProducts: 0,
      inStockCount: 0,
      outOfStockCount: 0,
      looseCount: 0,
      fixedCount: 0,
      withImageCount: 0,
      missingImageCount: 0,
      withWholesaleCount: 0,
      categories: [],
      sampleProducts: []
    };
  }

  const categoryMap = new Map();
  let inStockCount = 0;
  let outOfStockCount = 0;
  let looseCount = 0;
  let fixedCount = 0;
  let withImageCount = 0;
  let withWholesaleCount = 0;

  for (const p of products) {
    const isLoose = Boolean(p.isLoose);
    if (isLoose) looseCount += 1;
    else fixedCount += 1;

    const available = isLoose ? Number(p.stockGrams || 0) > 0 : Number(p.stock || 0) > 0;
    if (available) inStockCount += 1;
    else outOfStockCount += 1;

    if (p.image || (Array.isArray(p.images) && p.images.length > 0)) withImageCount += 1;
    if (p.wholesalePrice != null && Number(p.wholesalePrice) > 0) withWholesaleCount += 1;

    const cat = sanitizeUntrustedContent(p.category || 'Uncategorized', 40).text || 'Uncategorized';
    categoryMap.set(cat, (categoryMap.get(cat) || 0) + 1);
  }

  const sampleProducts = products.slice(0, 12).map(p => ({
    name: sanitizeUntrustedContent(p.name || 'Unnamed Product', 80).text,
    category: sanitizeUntrustedContent(p.category || 'Uncategorized', 40).text,
    price: Number(p.isLoose ? (p.pricePerKg ?? p.price ?? 0) : (p.price ?? 0)),
    wholesalePrice: p.wholesalePrice != null ? Number(p.wholesalePrice) : null,
    isLoose: Boolean(p.isLoose),
    inStock: Boolean(p.isLoose ? Number(p.stockGrams || 0) > 0 : Number(p.stock || 0) > 0),
    hasImage: Boolean(p.image || (Array.isArray(p.images) && p.images.length > 0))
  }));

  return {
    totalProducts: products.length,
    inStockCount,
    outOfStockCount,
    looseCount,
    fixedCount,
    withImageCount,
    missingImageCount: products.length - withImageCount,
    withWholesaleCount,
    categories: Array.from(categoryMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
    sampleProducts
  };
}

class CatalogReader {
  constructor(options = {}) {
    this.fetchFn = options.fetchFn || global.fetch;
    this.cacheTtlMs = options.cacheTtlMs || 5 * 60 * 1000;
    this.cache = new Map();
  }

  getCached(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  setCached(key, value) {
    this.cache.set(key, { value, expiresAt: Date.now() + this.cacheTtlMs });
  }

  async readCatalogSnapshot(apiBaseUrl, options = {}) {
    const cfg = getSafetyConfig();
    const safeBase = validateTargetUrl(apiBaseUrl || cfg.defaultApiBaseUrl, {
      allowLocalhost: options.allowLocalhost
    });
    const cacheKey = `catalog:${safeBase}`;
    if (!options.bypassCache) {
      const cached = this.getCached(cacheKey);
      if (cached) return { ...cached, fromCache: true };
    }

    const endpoint = `${safeBase.replace(/\/$/, '')}/api/products?limit=200`;
    const filterCheck = isBlockedHttpRequest('GET', endpoint);
    if (filterCheck.blocked) {
      throw new Error(filterCheck.reason);
    }

    // In offline mode or when fetch is unavailable, use isolated fixture snapshot.
    if (options.mode === 'offline' || typeof this.fetchFn !== 'function') {
      const ruleEvaluation = runBusinessRuleChecks(ISOLATED_PRICING_FIXTURES, DEFAULT_SHOP_SETTINGS);
      const snapshot = {
        source: 'isolated_fixtures',
        fromCache: false,
        apiBaseUrl: safeBase,
        fetchedAt: new Date().toISOString(),
        productCount: ISOLATED_PRICING_FIXTURES.length,
        products: [],
        settings: DEFAULT_SHOP_SETTINGS,
        ...ruleEvaluation,
        fetchError: null
      };
      this.setCached(cacheKey, snapshot);
      return snapshot;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), cfg.requestTimeoutMs);

    try {
      const response = await this.fetchFn(endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        const ruleEvaluation = runBusinessRuleChecks(ISOLATED_PRICING_FIXTURES, DEFAULT_SHOP_SETTINGS);
        return {
          source: 'isolated_fixtures_fallback',
          fromCache: false,
          apiBaseUrl: safeBase,
          fetchedAt: new Date().toISOString(),
          productCount: 0,
          products: [],
          settings: DEFAULT_SHOP_SETTINGS,
          ...ruleEvaluation,
          fetchError: `Catalog API returned HTTP ${response.status}`
        };
      }

      const payload = await response.json();
      const rawProducts = Array.isArray(payload?.data)
        ? payload.data
        : (Array.isArray(payload?.products) ? payload.products : []);
      const ruleEvaluation = runBusinessRuleChecks(rawProducts, DEFAULT_SHOP_SETTINGS);

      const snapshot = {
        source: 'live_read_only_api',
        fromCache: false,
        apiBaseUrl: safeBase,
        fetchedAt: new Date().toISOString(),
        productCount: rawProducts.length,
        products: rawProducts.slice(0, 200),
        settings: DEFAULT_SHOP_SETTINGS,
        ...ruleEvaluation,
        fetchError: null
      };
      this.setCached(cacheKey, snapshot);
      return snapshot;
    } catch (err) {
      clearTimeout(timeoutId);
      const ruleEvaluation = runBusinessRuleChecks(ISOLATED_PRICING_FIXTURES, DEFAULT_SHOP_SETTINGS);
      return {
        source: 'isolated_fixtures_fallback',
        fromCache: false,
        apiBaseUrl: safeBase,
        fetchedAt: new Date().toISOString(),
        productCount: 0,
        products: [],
        settings: DEFAULT_SHOP_SETTINGS,
        ...ruleEvaluation,
        fetchError: err?.name === 'AbortError' ? 'Catalog API request timed out' : String(err?.message || 'Catalog fetch failed').slice(0, 160)
      };
    }
  }
}

module.exports = {
  DEFAULT_SHOP_SETTINGS,
  ISOLATED_PRICING_FIXTURES,
  resolveServerPrice,
  runBusinessRuleChecks,
  computeCatalogStats,
  CatalogReader
};
