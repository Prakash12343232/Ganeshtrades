import { describe, expect, it, beforeEach } from 'vitest';
import { applySeo, getRouteSeo, INDEX_ROBOTS, NOINDEX_ROBOTS, SITE_URL } from './seo.js';

describe('SEO utility', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.title = '';
  });

  it('returns indexable metadata with canonical URL for public routes', () => {
    const home = getRouteSeo('/');
    expect(home.title).toContain('Ganesh Trades');
    expect(home.canonical).toBe(`${SITE_URL}/`);
    expect(home.robots).toBe(INDEX_ROBOTS);

    const products = getRouteSeo('/products/');
    expect(products.title).toContain('Products');
    expect(products.canonical).toBe(`${SITE_URL}/products`);
    expect(products.robots).toBe(INDEX_ROBOTS);

    const contact = getRouteSeo('/contact');
    expect(contact.canonical).toBe(`${SITE_URL}/contact`);
    expect(contact.robots).toBe(INDEX_ROBOTS);
  });

  it('returns noindex metadata for auth, customer-private, admin, and unknown routes', () => {
    for (const route of ['/login', '/register', '/cart', '/orders', '/admin/products', '/worker', '/does-not-exist']) {
      const seo = getRouteSeo(route);
      expect(seo.robots).toBe(NOINDEX_ROBOTS);
    }
  });

  it('applies document title, canonical link, meta tags, and optional JSON-LD cleanly', () => {
    applySeo({
      title: 'Toor Dal — Ganesh Trades',
      description: 'Fresh toor dal at best wholesale rates.',
      canonical: `${SITE_URL}/products/123`,
      ogType: 'product',
      jsonLd: { '@context': 'https://schema.org', '@type': 'Product', name: 'Toor Dal' },
    });

    expect(document.title).toBe('Toor Dal — Ganesh Trades');
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
      'Fresh toor dal at best wholesale rates.'
    );
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      `${SITE_URL}/products/123`
    );
    expect(document.head.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('product');
    expect(document.head.querySelector('script#gt-dynamic-jsonld')?.textContent).toContain('Toor Dal');

    applySeo(getRouteSeo('/'));
    expect(document.head.querySelector('script#gt-dynamic-jsonld')).toBeNull();
    expect(document.title).toContain('Ganesh Trades');
  });
});
