const axios = require('axios');
const { getCircuitBreaker, CircuitOpenError } = require('../utils/circuitBreaker');

// Google Custom Search JSON API was discontinued 2027-01-01.
// Search-a-licious is the maintained, free Open Food Facts product search:
// https://openfoodfacts.github.io/search-a-licious/users/ref-openapi/
// Product photos carry a CC BY-SA license: keep the source attribution in the storefront.
const SEARCH_URL = 'https://search.openfoodfacts.org/search';
const SOURCE = 'open_food_facts';
const PHOTO_HOSTS = new Set(['images.openfoodfacts.org', 'static.openfoodfacts.org']);
const RATE_LIMIT = 8; // below the documented 10 searches/minute/IP
const CACHE_LIMIT = 250;
const hitsCache = new Map();
let recentRequests = [];
const breaker = getCircuitBreaker('open_food_facts_image_search', {
  failureThreshold: 1, resetTimeoutMs: 60000
});

function isImageSearchConfigured() {
  return String(process.env.PRODUCT_IMAGE_AUTO_SEARCH || 'true').toLowerCase() !== 'false';
}

function isReliableImageUrl(url = '', code = '') {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
        !PHOTO_HOSTS.has(parsed.hostname) || parsed.search || parsed.hash) return false;
    const match = parsed.pathname.match(/^\/images\/products\/([0-9/]+)\/front(?:_[a-z]{2})?\.\d+\.\d+\.(?:jpg|jpeg|png|webp)$/i);
    return !!match && (!code || match[1].replace(/\//g, '') === String(code));
  } catch { return false; }
}

const normalize = (s = '') => String(s || '').normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = (s) => normalize(s).split(/\s+/).filter(Boolean);

const UNIT = '(?:kilograms?|kgs?|grams?|gms?|g|litres?|liters?|ltrs?|l|millilitres?|milliliters?|ml)';
function packOf(text) {
  const raw = String(text || '').toLowerCase();
  // Multipacks and multiple distinct quantities are intentionally left for review.
  if (/(?:\d\s*(?:[x×*])\s*\d|\d+\s*[a-z]+\s*[x×*]\s*\d|(?:pack|combo)\s+of\s+\d|\d+\s*(?:pk|pieces?|packs?)\b)/.test(raw)) return null;
  const matches = [...raw.matchAll(new RegExp('(\\d+(?:\\.\\d+)?)\\s*(' + UNIT + ')\\b', 'gi'))];
  if (!matches.length) return null;
  const values = new Set(matches.map((m) => {
    const u = m[2].toLowerCase();
    const amount = Number(m[1]);
    const volume = /^(?:l|ltr|lit|ml|millil)/.test(u);
    const multiplier = /^(?:kg|kilogram|l$|ltr|lit)/.test(u) ? 1000 : 1;
    return amount > 0 ? (volume ? 'ml:' : 'g:') + Math.round(amount * multiplier * 1000) / 1000 : '';
  }));
  return values.size === 1 ? [...values][0] || null : null;
}
function nameWords(value, brand) {
  const raw = String(value || '').replace(new RegExp('\\d+(?:\\.\\d+)?\\s*' + UNIT + '\\b', 'gi'), ' ');
  const ignore = new Set([...words(brand), 'pack', 'packet', 'pouch', 'pcs', 'piece']);
  return [...new Set(words(raw).filter((w) => !ignore.has(w)))].sort();
}
function brandsOf(value) {
  return (Array.isArray(value) ? value : String(value || '').split(','))
    .map((brand) => normalize(String(brand).replace(/^\w{2}:/, ''))).filter(Boolean);
}
function candidateFor({ name, brand, packSize }, products) {
  const expectedPack = packOf(packSize || name);
  const brandName = normalize(brand);
  if (!expectedPack) return null;
  const fullName = ' ' + normalize(name) + ' ';
  const matches = products.filter((p) => {
    if (!p || !/^\d{8,14}$/.test(String(p.code || '')) || !isReliableImageUrl(p.image_front_url, p.code)) return false;
    const brands = brandsOf(p.brands);
    // When the invoice omits a separate brand, require the candidate's brand
    // to appear verbatim in the invoice product name (never infer generic brands).
    const matchedBrand = brandName ? (brands.includes(brandName) ? brandName : '')
      : brands.find((b) => fullName.includes(' ' + b + ' '));
    if (!matchedBrand) return false;
    const expectedWords = nameWords(name, matchedBrand);
    if (!expectedWords.length) return false;
    if (packOf(p.quantity || p.product_name) !== expectedPack) return false;
    const actualWords = nameWords(p.product_name, matchedBrand);
    return expectedWords.length === actualWords.length && expectedWords.every((w, i) => w === actualWords[i]);
  });
  // A product can have old packaging photos for several different barcodes.
  // Require a unique matching barcode; never guess between different SKUs.
  const byCode = new Map(matches.map((p) => [String(p.code), p]));
  return byCode.size === 1 ? [...byCode.values()][0] : null;
}
function result(overrides = {}) {
  return {
    searched: false, found: false, imageUrl: '', source: SOURCE, confidence: 'none',
    manualImageRequired: true, message: 'No exact product photo found. Adding a photo later is optional.', ...overrides
  };
}
function cacheResult(key, value) {
  if (hitsCache.size >= CACHE_LIMIT) hitsCache.delete(hitsCache.keys().next().value);
  hitsCache.set(key, { value, expires: Date.now() + (value.found ? 24 * 60 : 10) * 60 * 1000 });
}
async function searchProductImage({ name, brand = '', packSize = '' }) {
  if (!isImageSearchConfigured()) return result({ message: 'Automatic photo search is disabled. Photo remains optional.' });
  if (!normalize(name) || !packOf(packSize || name)) {
    return result({ message: 'Product name or exact pack size is missing. Photo remains optional to avoid a wrong item.' });
  }
  const key = [normalize(name), normalize(brand), packOf(packSize || name)].join('|');
  const cached = hitsCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const now = Date.now();
  recentRequests = recentRequests.filter((t) => t > now - 60000);
  if (recentRequests.length >= RATE_LIMIT || !breaker.canRequest()) {
    return result({ message: 'Photo search is temporarily busy. Product can still be added without a photo.' });
  }
  // Only product identity is sent, never invoice, supplier, prices, or customer data.
  const q = [...new Set([...words(brand), ...nameWords(name, brand)])].join(' ').slice(0, 180);
  recentRequests.push(now);
  try {
    const { data } = await breaker.execute(() => axios.get(SEARCH_URL, {
      params: { q, page_size: 25, fields: 'code,product_name,brands,quantity,image_front_url' },
      headers: { 'User-Agent': 'GaneshTrades/1.0 (https://ganeshtrades.vercel.app)' },
      timeout: 3500, maxRedirects: 0, maxContentLength: 256 * 1024
    }));
    const products = Array.isArray(data?.hits) ? data.hits : [];
    const product = candidateFor({ name, brand, packSize }, products);
    const found = product ? result({
      searched: true, found: true, imageUrl: product.image_front_url, confidence: 'high',
      manualImageRequired: false, message: 'Exact name, brand and pack size matched. Photo: Open Food Facts contributors (CC BY-SA).'
    }) : result({ searched: true });
    cacheResult(key, found);
    return found;
  } catch (err) {
    return result({ searched: !(err instanceof CircuitOpenError), message: 'Photo provider is temporarily unavailable. Adding a photo later is optional.' });
  }
}

module.exports = { isImageSearchConfigured, isReliableImageUrl, searchProductImage, candidateFor, packOf };
