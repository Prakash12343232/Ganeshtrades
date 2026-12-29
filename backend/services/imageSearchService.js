const axios = require('axios');
const { getCircuitBreaker, CircuitOpenError } = require('../utils/circuitBreaker');

const cseBreaker = getCircuitBreaker('google_cse_image_search', {
  failureThreshold: 5,
  resetTimeoutMs: 30000
});

function isImageSearchConfigured() {
  return Boolean(
    (process.env.GOOGLE_CSE_API_KEY || '').trim() &&
    (process.env.GOOGLE_CSE_CX || '').trim()
  );
}

const BLOCKED_IMAGE_DOMAINS = [
  'shutterstock.com',
  'istockphoto.com',
  'gettyimages.com',
  'alamy.com',
  '123rf.com',
  'dreamstime.com',
  'depositphotos.com'
];

function isReliableImageUrl(url = '') {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_IMAGE_DOMAINS.some((d) => host.includes(d))) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Search Google Custom Search Image API for a product photo.
 * Protected by a circuit breaker; never returns placeholder/fake URLs when unconfigured or unreliable.
 */
async function searchProductImage({ name, brand = '', packSize = '' }) {
  const apiKey = (process.env.GOOGLE_CSE_API_KEY || '').trim();
  const cx = (process.env.GOOGLE_CSE_CX || '').trim();

  if (!apiKey || !cx) {
    return {
      searched: false,
      found: false,
      imageUrl: '',
      source: 'google_cse_unconfigured',
      confidence: 'none',
      manualImageRequired: true,
      message: 'Google image search is not configured (set GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX). Manual image upload required.'
    };
  }

  const queryParts = [brand, name, packSize, 'grocery product pack']
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const query = queryParts.join(' ');

  if (!query) {
    return {
      searched: false,
      found: false,
      imageUrl: '',
      source: 'google_cse',
      confidence: 'none',
      manualImageRequired: true,
      message: 'Insufficient product metadata for image search. Manual image upload required.'
    };
  }

  try {
    const { data } = await cseBreaker.execute(() =>
      axios.get('https://www.googleapis.com/customsearch/v1', {
        params: {
          key: apiKey,
          cx,
          q: query,
          searchType: 'image',
          num: 5,
          safe: 'active',
          imgType: 'photo'
        },
        timeout: 8000
      })
    );

    const items = Array.isArray(data?.items) ? data.items : [];
    const reliable = items.find((item) => isReliableImageUrl(item?.link));

    if (!reliable) {
      return {
        searched: true,
        found: false,
        imageUrl: '',
        source: 'google_cse',
        confidence: 'none',
        manualImageRequired: true,
        message: 'No reliable non-watermarked product image found. Manual image upload required.'
      };
    }

    return {
      searched: true,
      found: true,
      imageUrl: reliable.link,
      source: 'google_cse',
      confidence: 'medium',
      manualImageRequired: false,
      message: `Image found via Google Search (${reliable.displayLink || 'web'})`
    };
  } catch (err) {
    const circuitOpen = err instanceof CircuitOpenError;
    return {
      searched: !circuitOpen,
      found: false,
      imageUrl: '',
      source: 'google_cse',
      confidence: 'none',
      manualImageRequired: true,
      circuitOpen,
      message: `Image search failed (${err?.response?.data?.error?.message || err.message}). Manual image upload required.`
    };
  }
}

module.exports = {
  isImageSearchConfigured,
  isReliableImageUrl,
  searchProductImage
};
