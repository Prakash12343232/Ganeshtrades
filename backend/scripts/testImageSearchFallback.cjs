const assert = require('node:assert/strict');
const axios = require('axios');
const { productSearchName, webCandidateFor, searchProductImage } = require('../services/imageSearchService');
const input = { name: 'CDM CRACKLE 36G RS.50..', brand: 'Cadbury', packSize: '36g' };
const hit = { title: 'Cadbury Dairy Milk Crackle Chocolate 36g', original: 'https://cdn.example.com/crackle.jpg', link: 'https://www.example.com/crackle' };
(async () => {
  assert.equal(productSearchName(input.name, input.brand), 'cadbury dairy milk crackle');
  assert.equal(productSearchName('PERK 10.3GX48 UNIT RS.5', 'Perk'), 'cadbury perk');
  assert.equal(productSearchName('FIVE STAR 9.8GX54U FLOWPCK R', 'Five Star'), 'cadbury 5 star');
  assert.equal(webCandidateFor(input, [hit]).suggestedImageUrl, hit.original);
  assert.equal(webCandidateFor(input, [{ ...hit, title: 'Cadbury Dairy Milk Crackle 36g x 2' }]), null);
  assert.equal(webCandidateFor(input, [{ ...hit, title: 'Cadbury Dairy Milk Fruit & Nut 36g' }]), null);
  assert.equal(webCandidateFor(input, [{ ...hit, title: 'Cadbury Dairy Milk Crackle 30g' }]), null);
  assert.equal(webCandidateFor(input, [{ ...hit, original: 'https://127.0.0.1/photo.jpg' }]), null);
  assert.equal(webCandidateFor(input, [{ ...hit, original: 'https://u:p@cdn.example.com/photo.jpg' }]), null);
  assert.equal(webCandidateFor({ ...input, brand: '' }, [hit]), null);
  const get = axios.get, before = process.env.SERPAPI_API_KEY;
  let requests = [];
  process.env.SERPAPI_API_KEY = 'test-key';
  axios.get = async (url, opts) => {
    requests.push({url, params: opts.params});
    return { data: url.includes('openfoodfacts') ? { hits: [] } : { images_results: [hit] } };
  };
  try {
    const result = await searchProductImage(input);
    assert.equal(result.source, 'google_images');
    assert.equal(result.suggestedImageUrl, hit.original);
    assert.equal(result.found, false);
    assert.equal(result.imageUrl, '');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].params.q, 'cadbury dairy milk crackle 36g India product pack');
    assert.ok(!requests[1].params.q.includes('50'));
    const cached = await searchProductImage(input);
    assert.equal(cached.suggestedImageUrl, hit.original);
    assert.equal(requests.length, 2);
    const approval = await searchProductImage(input, { allowWebFallback: false });
    assert.equal(approval.imageUrl, '');
    assert.equal(approval.suggestedImageUrl, undefined);
    assert.equal(requests.length, 2);
  } finally {
    axios.get = get;
    if (before === undefined) delete process.env.SERPAPI_API_KEY;
    else process.env.SERPAPI_API_KEY = before;
  }
  console.log('PASS: query normalization, exact pack, variant/URL guards, opt-in photo approval, cache and fallback.');
})().catch(e => { console.error(e); process.exit(1); });
