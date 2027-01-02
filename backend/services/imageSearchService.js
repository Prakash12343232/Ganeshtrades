const axios = require('axios');
const { getCircuitBreaker, CircuitOpenError } = require('../utils/circuitBreaker');

// Google Custom Search JSON API was discontinued 2027-01-01.
// Search-a-licious is the maintained, free Open Food Facts product search:
// https://openfoodfacts.github.io/search-a-licious/users/ref-openapi/
// Product photos carry a CC BY-SA license: keep the source attribution in the storefront.
const SEARCH_URL = 'https://search.openfoodfacts.org/search';
const SOURCE = 'open_food_facts';
const GOOGLE_IMAGES_URL = 'https://serpapi.com/search.json';
const WEB_SOURCE = 'google_images';
let webRequests = [];
const webCache = new Map();
const webBreaker = getCircuitBreaker('google_images_search', { failureThreshold: 2, resetTimeoutMs: 60000 });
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
// Remove invoice-specific price and carton notation from the search query,
// without altering the product's stored name, price, pack size or inventory.
function productSearchName(name, brand = '') {
  let clean = String(name || '')
    .replace(/(?:\b(?:rs\.?|mrp)\s*|₹\s*)\d+(?:\.\d+)?/gi, ' ')
    .replace(/\s*[x×*]\s*\d+\s*(?:units?|u|pcs|pieces?)?\b/gi, ' ')
    .replace(/\b(?:flow\s*pack|flowpck|flowpack)\b(?:\s+R\b)?/gi, ' ')
    .replace(new RegExp('\\d+(?:\\.\\d+)?\\s*' + UNIT + '\\b', 'gi'), ' ');
  if (/\bcadbury\b/i.test(brand)) clean = clean.replace(/\bcdm\b/gi, 'Dairy Milk').replace(/\bbig b\b/gi, 'big bar');
  clean = clean.replace(/\bfive star\b/gi, '5 star');
  const branded = String(brand).replace(/\bfive star\b/gi, '5 star');
  const prefix = /^(?:perk|5 star)$/i.test(branded.trim()) ? 'Cadbury ' + branded : branded;
  return [...new Set([...words(prefix), ...words(clean)])].join(' ');
}

function publicHttpsUrl(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
        !parsed.hostname.includes('.') || /^(?:\d|\[)/.test(parsed.hostname) ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(parsed.hostname)) return '';
    return parsed.href.length <= 1800 ? parsed.href : '';
  } catch { return ''; }
}

// Search-engine result titles are evidence of a possible match, not proof
// of image authenticity or usage rights. Never auto-publish these candidates.
function webCandidateFor(input, hits) {
  const expectedPack = packOf(input.packSize || input.name);
  const identity = productSearchName(input.name, input.brand);
  const tokens = words(identity);
  if (!expectedPack || !input.brand || tokens.length < 2) return null;
  for (const hit of Array.isArray(hits) ? hits.slice(0, 35) : []) {
    const title = String(hit?.title || '').slice(0, 200);
    const titleWords = words(title.replace(/\bfive star\b/gi, '5 star'));
    if (packOf(title) !== expectedPack || !tokens.every(w => titleWords.includes(w))) continue;
    const suggestedImageUrl = publicHttpsUrl(hit.original);
    const sourcePage = publicHttpsUrl(hit.link);
    if (!suggestedImageUrl || !sourcePage) continue;
    return { suggestedImageUrl, sourcePage, candidateTitle: title };
  }
  return null;
}

async function searchGoogleImage(input, fallback) {
  const apiKey = process.env.SERPAPI_API_KEY;
  if (!apiKey || !input.brand) return fallback;
  const pack = packOf(input.packSize || input.name);
  const identity = productSearchName(input.name, input.brand);
  if (!pack || words(identity).length < 2) return fallback;
  const [unit, amount] = pack.split(':');
  const q = identity + ' ' + amount + unit + ' India product pack';
  const cached = webCache.get(q);
  if (cached && cached.expires > Date.now()) return cached.value;
  const now = Date.now();
  webRequests = webRequests.filter(t => t > now - 3600000);
  // Dedicated FREE account also enforces its 250/month quota. Stay below
  // its 50/h throughput, no auto top-up, and no retry on quota errors.
  if (webRequests.length >= 45 || !webBreaker.canRequest()) return fallback;
  webRequests.push(now);
  try {
    const { data } = await webBreaker.execute(() => axios.get(GOOGLE_IMAGES_URL, {
      params: { engine: 'google_images', q, gl: 'in', hl: 'en', google_domain: 'google.co.in', safe: 'active', api_key: apiKey },
      // Live exact-size query measured 7.11s; allow normal provider latency.
      timeout: 14000, maxRedirects: 0, maxContentLength: 2 * 1024 * 1024
    }));
    if (data?.error) return fallback;
    const candidate = webCandidateFor(input, data?.images_results);
    const value = candidate ? result({
      searched: true, source: WEB_SOURCE, confidence: 'review', ...candidate,
      message: 'Possible exact-size Google Images match. Verify the packaging and permission to use the photo before selecting it.'
    }) : fallback;
    if (webCache.size >= CACHE_LIMIT) webCache.delete(webCache.keys().next().value);
    webCache.set(q, { value, expires: now + (candidate ? 24 : 1) * 60 * 60 * 1000 });
    return value;
  } catch { return fallback; }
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
async function searchProductImage({ name, brand = '', packSize = '' }, { allowWebFallback = true } = {}) {
  const input = { name, brand, packSize };
  const fallback = value => allowWebFallback && !value.found ? searchGoogleImage(input, value) : value;
  if (!isImageSearchConfigured()) return result({ message: 'Automatic photo search is disabled. Photo remains optional.' });
  if (!normalize(name) || !packOf(packSize || name)) {
    return result({ message: 'Product name or exact pack size is missing. Photo remains optional to avoid a wrong item.' });
  }
  const key = [normalize(name), normalize(brand), packOf(packSize || name)].join('|');
  const cached = hitsCache.get(key);
  if (cached && cached.expires > Date.now()) return fallback(cached.value);
  const now = Date.now();
  recentRequests = recentRequests.filter((t) => t > now - 60000);
  if (recentRequests.length >= RATE_LIMIT || !breaker.canRequest()) {
    return fallback(result({ message: 'Photo search is temporarily busy. Product can still be added without a photo.' }));
  }
  // Only cleaned product identity is sent, never invoice, supplier, prices, or customer data.
  const q = productSearchName(name, brand).slice(0, 180);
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
    return fallback(found);
  } catch (err) {
    return fallback(result({ searched: !(err instanceof CircuitOpenError), message: 'Photo provider is temporarily unavailable. Adding a photo later is optional.' }));
  }
}

module.exports = { isImageSearchConfigured, isReliableImageUrl, searchProductImage, candidateFor, packOf, productSearchName, webCandidateFor, searchGoogleImage };
