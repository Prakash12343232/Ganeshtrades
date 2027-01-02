const crypto = require('crypto');
const { searchProductImage } = require('./imageSearchService');
const { getCircuitBreaker, CircuitOpenError } = require('../utils/circuitBreaker');

const geminiOcrBreaker = getCircuitBreaker('gemini_bill_ocr', {
  failureThreshold: 4,
  resetTimeoutMs: 30000
});

const VALID_CATEGORIES = new Set([
  'rice_grains', 'dal_pulses', 'spices', 'oil_ghee', 'flour',
  'sugar_jaggery', 'tea_coffee', 'snacks', 'beverages', 'dairy',
  'fruits', 'vegetables', 'dry_fruits', 'cleaning', 'personal_care',
  'packaged_food', 'bakery', 'frozen', 'other'
]);

const VALID_UNITS = new Set(['kg', 'g', 'l', 'ml', 'piece', 'packet', 'dozen', 'box']);

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function normalizeUnit(rawUnit = '') {
  const u = String(rawUnit || '').toLowerCase().trim();
  if (['kg', 'kgs', 'kilogram', 'kilograms'].includes(u)) return 'kg';
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(u)) return 'g';
  if (['l', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters'].includes(u)) return 'l';
  if (['ml', 'millilitre', 'milliliter'].includes(u)) return 'ml';
  if (['pc', 'pcs', 'piece', 'pieces', 'nos', 'unit'].includes(u)) return 'piece';
  if (['pkt', 'pkts', 'pack', 'packet', 'packets', 'pouch', 'bag', 'bags'].includes(u)) return 'packet';
  if (['doz', 'dozen', 'dz'].includes(u)) return 'dozen';
  if (['box', 'boxes', 'case', 'carton', 'ctn'].includes(u)) return 'box';
  return VALID_UNITS.has(u) ? u : 'packet';
}

function normalizeCategory(rawCategory = '', itemName = '') {
  const c = String(rawCategory || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (VALID_CATEGORIES.has(c)) return c;

  const text = `${c} ${String(itemName || '').toLowerCase()}`;
  if (/(rice|basmati|poha|wheat|grain|millet|suji|rava)/.test(text)) return 'rice_grains';
  if (/(dal|toor|moong|chana|masoor|urad|rajma|pulse)/.test(text)) return 'dal_pulses';
  if (/(atta|flour|maida|besan)/.test(text)) return 'flour';
  if (/(oil|ghee|butter|mustard|sunflower|soyabean|vanaspati)/.test(text)) return 'oil_ghee';
  if (/(spice|masala|turmeric|haldi|mirch|jeera|dhania|pepper)/.test(text)) return 'spices';
  if (/(sugar|jaggery|gud|shakkar)/.test(text)) return 'sugar_jaggery';
  if (/(tea|chai|coffee)/.test(text)) return 'tea_coffee';
  if (/(milk|curd|paneer|cheese|dairy)/.test(text)) return 'dairy';
  if (/(biscuit|chips|namkeen|snack|noodle|maggi)/.test(text)) return 'snacks';
  if (/(juice|cola|drink|soda|beverage|water)/.test(text)) return 'beverages';
  if (/(almond|cashew|raisin|dry_fruit|badam|kaju)/.test(text)) return 'dry_fruits';
  if (/(soap|detergent|cleaner|harpic|surf|vim|cleaning)/.test(text)) return 'cleaning';
  if (/(shampoo|toothpaste|cream|lotion|personal)/.test(text)) return 'personal_care';
  if (/(sauce|jam|pickle|packaged)/.test(text)) return 'packaged_food';
  return 'other';
}

function normalizeTextForMatch(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/(\d+)\s*(kgs?|kilograms?)\b/g, '$1kg')
    .replace(/(\d+)\s*(gms?|grams?)\b/g, '$1g')
    .replace(/(\d+)\s*(ltrs?|litres?|liters?|l)\b/g, '$1l')
    .replace(/(\d+)\s*(ml)\b/g, '$1ml')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(str = '') {
  const norm = normalizeTextForMatch(str);
  return norm ? norm.split(/\s+/).filter(Boolean) : [];
}

function extractPackToken(str = '') {
  const norm = normalizeTextForMatch(str);
  const m = norm.match(/\b\d+(?:\.\d+)?(?:kg|g|l|ml)\b/);
  return m ? m[0] : '';
}

function computeProductMatchScore(billItem, product) {
  const itemSku = String(billItem.sku || '').trim().toLowerCase();
  const prodSku = String(product.sku || '').trim().toLowerCase();
  if (itemSku && prodSku && itemSku === prodSku) return 100;

  const itemFull = normalizeTextForMatch(`${billItem.brand || ''} ${billItem.rawName || ''} ${billItem.packSize || ''}`);
  const prodFull = normalizeTextForMatch(`${product.brand || ''} ${product.name || ''}`);

  if (!itemFull || !prodFull) return 0;
  if (itemFull === prodFull) return 99;

  const itemTokens = new Set(tokenize(itemFull));
  const prodTokens = new Set(tokenize(prodFull));
  if (itemTokens.size === 0 || prodTokens.size === 0) return 0;

  let intersection = 0;
  for (const t of itemTokens) {
    if (prodTokens.has(t)) intersection += 1;
  }

  const union = new Set([...itemTokens, ...prodTokens]).size;
  const jaccard = union > 0 ? intersection / union : 0;
  const recall = intersection / itemTokens.size;
  let score = (jaccard * 0.55 + recall * 0.45) * 100;

  // Brand agreement boost/penalty
  const itemBrand = normalizeTextForMatch(billItem.brand || '');
  const prodBrand = normalizeTextForMatch(product.brand || '');
  if (itemBrand && prodBrand) {
    if (itemBrand === prodBrand || prodFull.includes(itemBrand)) {
      score += 8;
    } else {
      score -= 10;
    }
  }

  // Pack-size agreement boost/penalty (prevents matching 1kg pack to 5kg pack silently)
  const itemPack = extractPackToken(`${billItem.packSize || ''} ${billItem.rawName || ''}`);
  const prodPack = extractPackToken(product.name || '');
  if (itemPack && prodPack) {
    if (itemPack === prodPack) {
      score += 10;
    } else {
      score -= 22;
    }
  }

  return Math.max(0, Math.min(100, Math.round(score)));
}

function parseGramsFromPack(packSize = '', rawName = '') {
  const text = normalizeTextForMatch(`${packSize} ${rawName}`);
  const kgMatch = text.match(/\b(\d+(?:\.\d+)?)kg\b/);
  if (kgMatch) return Math.round(Number(kgMatch[1]) * 1000);
  const gMatch = text.match(/\b(\d+(?:\.\d+)?)g\b/);
  if (gMatch) return Math.round(Number(gMatch[1]));
  return 0;
}

function computeRecommendedSellingPrice({ purchasePrice = 0, mrp = 0, gstPercent = 0, existingProduct = null }) {
  const baseCost = Math.max(0, Number(purchasePrice) || 0);
  const safeMrp = Math.max(0, Number(mrp) || 0);
  const gst = Math.max(0, Number(gstPercent) || 0);
  const landedCost = round2(baseCost * (1 + gst / 100));

  // Default grocery margins: 14% retail, 7% wholesale, never exceeding MRP if MRP is given
  let retailTarget = landedCost > 0 ? round2(landedCost * 1.14) : safeMrp;
  if (safeMrp > 0 && retailTarget > safeMrp) {
    retailTarget = round2(safeMrp);
  }
  if (safeMrp > 0 && landedCost <= 0) {
    retailTarget = round2(safeMrp * 0.95);
  }

  let wholesaleTarget = landedCost > 0 ? round2(landedCost * 1.07) : round2(retailTarget * 0.94);
  if (retailTarget > 0 && wholesaleTarget > retailTarget) {
    wholesaleTarget = retailTarget;
  }

  let pricingRuleNote = `Landed cost ₹${landedCost.toFixed(2)} (+14% retail margin`;
  if (safeMrp > 0) pricingRuleNote += `, MRP cap ₹${safeMrp.toFixed(2)}`;
  pricingRuleNote += ')';

  if (existingProduct) {
    const currentPrice = Number(existingProduct.price) || 0;
    const diff = round2(retailTarget - currentPrice);
    if (Math.abs(diff) >= 0.5) {
      pricingRuleNote = `Current price ₹${currentPrice.toFixed(2)} vs suggested ₹${retailTarget.toFixed(2)} (${diff > 0 ? '+' : ''}₹${diff}). Requires explicit admin approval to update.`;
    } else {
      pricingRuleNote = `Matches existing selling price ₹${currentPrice.toFixed(2)}.`;
    }
  }

  return {
    landedCost,
    suggestedSellingPrice: retailTarget,
    suggestedWholesalePrice: wholesaleTarget,
    pricingRuleNote
  };
}

function buildBillKey({ supplierId, supplierNameExtracted, invoiceNumber, invoiceDate, totalBillAmount }) {
  const cleanInvoice = String(invoiceNumber || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!cleanInvoice) return '';
  const supplierKey = supplierId
    ? String(supplierId)
    : normalizeTextForMatch(supplierNameExtracted || 'unknown').replace(/\s+/g, '');
  const datePart = invoiceDate && !Number.isNaN(new Date(invoiceDate).getTime())
    ? new Date(invoiceDate).toISOString().slice(0, 10)
    : `amt_${round2(totalBillAmount)}`;
  return `${supplierKey}::${cleanInvoice}::${datePart}`;
}

function computeFileHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function parseExtractedPayload(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('OCR output must be a JSON object');
  }
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems
    .filter((it) => it && String(it.name || it.rawName || '').trim().length > 0)
    .slice(0, 200)
    .map((it, idx) => {
      const rawName = String(it.name || it.rawName || '').trim().slice(0, 250);
      const brand = String(it.brand || '').trim().slice(0, 100);
      const packSize = String(it.packSize || '').trim().slice(0, 60);
      const quantityPurchased = Math.max(0, Number(it.quantity ?? it.quantityPurchased ?? 0) || 0);
      const purchasePrice = Math.max(0, round2(it.purchasePrice ?? it.rate ?? it.unitPrice ?? 0));
      const mrp = Math.max(0, round2(it.mrp ?? 0));
      const gstPercent = Math.min(100, Math.max(0, round2(it.gstPercent ?? it.gst ?? 0)));
      const discountAmount = Math.max(0, round2(it.discountAmount ?? it.discount ?? 0));
      const lineTotal = Math.max(
        0,
        round2(it.lineTotal ?? it.total ?? (quantityPurchased * purchasePrice - discountAmount))
      );

      return {
        lineIndex: idx + 1,
        rawName,
        brand,
        packSize,
        sku: String(it.sku || '').trim(),
        category: normalizeCategory(it.category, rawName),
        unit: normalizeUnit(it.unit),
        quantityPurchased,
        purchasePrice,
        mrp,
        gstPercent,
        discountAmount,
        lineTotal
      };
    });

  let invoiceDate = null;
  if (raw.invoiceDate) {
    const parsed = new Date(raw.invoiceDate);
    if (!Number.isNaN(parsed.getTime())) invoiceDate = parsed;
  }

  return {
    supplierNameExtracted: String(raw.supplierName || raw.supplierNameExtracted || '').trim().slice(0, 200),
    supplierGstinExtracted: String(raw.supplierGstin || raw.gstNumber || '').trim().slice(0, 30),
    invoiceNumber: String(raw.invoiceNumber || '').trim().slice(0, 100),
    invoiceDate,
    totalBillAmount: Math.max(0, round2(raw.totalAmount ?? raw.totalBillAmount ?? items.reduce((s, i) => s + i.lineTotal, 0))),
    items
  };
}

const DEFAULT_OCR_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

function getOcrModelCandidates() {
  const preferred = String(process.env.GEMINI_OCR_MODEL || '').trim();
  const ordered = preferred ? [preferred, ...DEFAULT_OCR_MODELS] : DEFAULT_OCR_MODELS;
  return [...new Set(ordered.filter(Boolean))];
}

function formatOcrProviderError(status, rawBody = '') {
  let providerMessage = '';
  let providerStatus = '';
  try {
    const parsed = JSON.parse(rawBody);
    providerMessage = String(parsed?.error?.message || parsed?.message || '').trim();
    providerStatus = String(parsed?.error?.status || '').trim();
  } catch {
    providerMessage = String(rawBody || '').replace(/\s+/g, ' ').trim();
  }

  if (status === 503 || status === 502 || status === 504 || providerStatus === 'UNAVAILABLE') {
    return `AI OCR service is temporarily experiencing high demand (HTTP ${status || 503}). Please try scanning again in a few seconds.`;
  }
  if (status === 429 || providerStatus === 'RESOURCE_EXHAUSTED') {
    return 'AI OCR rate limit reached (HTTP 429). Please wait a moment and try again.';
  }
  if (status === 401 || status === 403) {
    return `AI OCR authentication failed (HTTP ${status}). Please verify GEMINI_API_KEY in backend settings.`;
  }
  const cleanDetail = (providerMessage || `HTTP ${status}`).replace(/\s+/g, ' ').slice(0, 140);
  return `AI OCR provider error (HTTP ${status}): ${cleanDetail}`;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callGeminiOcrModel({ model, apiKey, prompt, mimeType, base64Data, timeoutMs }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: prompt },
                {
                  inlineData: {
                    mimeType,
                    data: base64Data
                  }
                }
              ]
            }
          ],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 4096,
            responseMimeType: 'application/json'
          }
        })
      }
    );

    if (!response.ok) {
      const errBody = typeof response.text === 'function' ? await response.text() : '';
      const err = new Error(formatOcrProviderError(response.status, errBody));
      err.status = response.status;
      err.isHttpFailure = true;
      err.retryable = response.status === 429 || response.status === 404 || response.status >= 500;
      throw err;
    }

    const json = await response.json();
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) {
      const emptyErr = new Error('AI OCR returned an empty response for this document.');
      emptyErr.retryable = true;
      throw emptyErr;
    }

    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsedJson = JSON.parse(cleaned);
    return {
      model,
      data: parseExtractedPayload(parsedJson)
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Call Gemini Vision / Document AI to parse a supplier bill image or PDF.
 * Automatically retries and falls back across Gemini Flash models on transient 429/503 spikes.
 * Never fabricates items when unconfigured or when AI extraction fails.
 */
async function extractBillWithAI({ buffer, mimeType }) {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      provider: 'none',
      error: 'AI bill OCR is not configured (set GEMINI_API_KEY in backend environment variables).'
    };
  }

  const prompt = [
    'You are an invoice OCR parser for an Indian grocery and wholesale store (Ganesh Trades).',
    'Extract structured supplier bill details strictly as valid JSON (no markdown fences, no commentary).',
    'Schema:',
    '{',
    '  "supplierName": "string",',
    '  "supplierGstin": "string",',
    '  "invoiceNumber": "string",',
    '  "invoiceDate": "YYYY-MM-DD or empty string",',
    '  "totalAmount": number,',
    '  "items": [',
    '    {',
    '      "name": "product name including variant",',
    '      "brand": "brand name if visible else empty string",',
    '      "packSize": "e.g. 5kg, 1L, 500g, 12pcs",',
    '      "category": "one of rice_grains, dal_pulses, spices, oil_ghee, flour, sugar_jaggery, tea_coffee, snacks, beverages, dairy, fruits, vegetables, dry_fruits, cleaning, personal_care, packaged_food, bakery, frozen, other",',
    '      "unit": "one of kg, g, l, ml, piece, packet, dozen, box",',
    '      "quantity": number,',
    '      "purchasePrice": number (per unit/pack cost before or per invoice line),',
    '      "mrp": number (0 if not printed),',
    '      "gstPercent": number (0 if not printed),',
    '      "discountAmount": number (0 if not printed),',
    '      "lineTotal": number',
    '    }',
    '  ]',
    '}',
    'If a field is illegible, use 0 for numbers or "" for strings. Never invent items not present on the bill.'
  ].join('\n');

  const models = getOcrModelCandidates();
  const base64Data = buffer.toString('base64');
  const retryDelayMs = process.env.NODE_ENV === 'test' ? 10 : 750;
  const startedAt = Date.now();
  const totalBudgetMs = 22000;
  let lastModel = models[0];

  try {
    const result = await geminiOcrBreaker.execute(async () => {
      let lastErr = null;

      for (let i = 0; i < models.length; i += 1) {
        const model = models[i];
        lastModel = model;
        const elapsed = Date.now() - startedAt;
        const remainingMs = totalBudgetMs - elapsed;
        if (i > 0 && remainingMs < 2500) break;

        try {
          return await callGeminiOcrModel({
            model,
            apiKey,
            prompt,
            mimeType,
            base64Data,
            timeoutMs: Math.min(14000, Math.max(3000, remainingMs))
          });
        } catch (err) {
          lastErr = err;
          const isAbort = err?.name === 'AbortError';
          const canRetry = err?.retryable || isAbort || !err?.status;
          if (!canRetry || i === models.length - 1) {
            throw err;
          }
          await sleepMs(retryDelayMs * (i + 1));
        }
      }

      throw lastErr || new Error('AI OCR extraction failed.');
    });

    return {
      ok: true,
      provider: result.model,
      data: result.data
    };
  } catch (err) {
    const isCircuitOpen = err instanceof CircuitOpenError;
    const retryable = isCircuitOpen || err?.retryable || !err?.status || err.status >= 500 || err.status === 429;
    const message = isCircuitOpen
      ? 'AI OCR service is temporarily busy due to repeated provider errors. Please try again in 30 seconds.'
      : (err?.isHttpFailure
          ? err.message
          : `Failed to parse AI bill OCR output: ${String(err?.message || 'Unexpected error').slice(0, 140)}`);
    return {
      ok: false,
      provider: lastModel,
      retryable,
      circuitOpen: isCircuitOpen,
      error: message
    };
  }
}

async function enrichBillItems(extractedItems, allProducts, { runImageSearch = true } = {}) {
  const enriched = [];

  for (const item of extractedItems) {
    const scored = allProducts
      .map((prod) => ({
        product: prod,
        score: computeProductMatchScore(item, prod)
      }))
      .filter((entry) => entry.score >= 30)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    const best = scored[0];
    let matchStatus = 'new';
    let matchedProduct = null;
    let matchedProductSnapshot = null;
    let recommendedAction = 'create_new';
    let matchConfidence = best ? best.score : 0;

    if (best && best.score >= 78) {
      matchStatus = 'matched';
      matchedProduct = best.product._id;
      recommendedAction = 'restock';
    } else if (best && best.score >= 45) {
      matchStatus = 'uncertain';
      matchedProduct = best.product._id;
      recommendedAction = 'restock';
    }

    const targetExisting = best && best.score >= 45 ? best.product : null;
    if (targetExisting) {
      matchedProductSnapshot = {
        name: targetExisting.name,
        brand: targetExisting.brand || '',
        sku: targetExisting.sku || '',
        unit: targetExisting.unit,
        currentPrice: targetExisting.price,
        currentWholesalePrice: targetExisting.wholesalePrice || 0,
        currentStock: targetExisting.stock,
        allowLooseSelling: Boolean(targetExisting.allowLooseSelling),
        stockGrams: targetExisting.stockGrams || 0
      };
    }

    const pricing = computeRecommendedSellingPrice({
      purchasePrice: item.purchasePrice,
      mrp: item.mrp,
      gstPercent: item.gstPercent,
      existingProduct: targetExisting
    });

    const isLooseRestock = Boolean(targetExisting?.allowLooseSelling);
    let stockGramsToAdd = 0;
    if (isLooseRestock) {
      const packGrams = parseGramsFromPack(item.packSize, item.rawName);
      if (packGrams > 0) {
        stockGramsToAdd = Math.round(item.quantityPurchased * packGrams);
      } else if (item.unit === 'kg') {
        stockGramsToAdd = Math.round(item.quantityPurchased * 1000);
      } else if (item.unit === 'g') {
        stockGramsToAdd = Math.round(item.quantityPurchased);
      }
    }

    const imageSearch = {
      searched: false,
      found: false,
      imageUrl: '',
      source: '',
      confidence: 'none',
      manualImageRequired: false,
      message: ''
    };

    enriched.push({
      lineIndex: item.lineIndex,
      rawName: item.rawName,
      brand: item.brand,
      packSize: item.packSize,
      category: item.category,
      unit: item.unit,
      quantityPurchased: item.quantityPurchased,
      purchasePrice: item.purchasePrice,
      mrp: item.mrp,
      gstPercent: item.gstPercent,
      discountAmount: item.discountAmount,
      lineTotal: item.lineTotal,
      matchStatus,
      matchConfidence,
      matchedProduct,
      matchedProductSnapshot,
      candidateMatches: scored.map((s) => ({
        product: s.product._id,
        name: s.product.name,
        brand: s.product.brand || '',
        unit: s.product.unit,
        price: s.product.price,
        stock: s.product.stock,
        score: s.score
      })),
      recommendedAction,
      isLooseRestock,
      stockGramsToAdd,
      suggestedSellingPrice: pricing.suggestedSellingPrice,
      suggestedWholesalePrice: pricing.suggestedWholesalePrice,
      pricingRuleNote: pricing.pricingRuleNote,
      approvePriceUpdate: false, // Never auto-overwrite existing prices
      imageSearch
    });
  }

  // Bounded parallel queries keep multi-line bills responsive. A slow image
  // provider is never allowed to prevent the inventory review.
  if (runImageSearch) {
    const newItems = enriched.filter(item => item.matchStatus === 'new');
    const deadline = Date.now() + 22000;
    for (let i = 0; i < newItems.length; i += 4) {
      if (Date.now() >= deadline) {
        for (const item of newItems.slice(i)) item.imageSearch = {
          ...item.imageSearch, manualImageRequired: true, message: 'Automatic photo search paused; adding a photo is optional.'
        };
        break;
      }
      await Promise.all(newItems.slice(i, i + 4).map(async item => {
        item.imageSearch = await searchProductImage({ name: item.rawName, brand: item.brand, packSize: item.packSize });
      }));
    }
  }
  return enriched;
}

module.exports = {
  round2,
  normalizeUnit,
  normalizeCategory,
  normalizeTextForMatch,
  computeProductMatchScore,
  computeRecommendedSellingPrice,
  buildBillKey,
  computeFileHash,
  parseExtractedPayload,
  extractBillWithAI,
  enrichBillItems
};
