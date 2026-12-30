export const SITE_URL = (import.meta.env?.VITE_SITE_URL || 'https://ganeshtrades.pages.dev').replace(/\/+$/, '');
export const SITE_NAME = 'Ganesh Trades';
export const DEFAULT_IMAGE = `${SITE_URL}/logo.png`;
export const INDEX_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
export const NOINDEX_ROBOTS = 'noindex, nofollow';

export const DEFAULT_SEO = {
  title: 'Ganesh Trades — Online Grocery & Wholesale Store',
  description:
    'Ganesh Trades is your trusted online grocery and wholesale store. Shop fresh rice, dal, pulses, spices, oil, ghee, dry fruits, and bulk essentials with fast local delivery.',
  canonical: `${SITE_URL}/`,
  robots: INDEX_ROBOTS,
  ogType: 'website',
  image: DEFAULT_IMAGE,
};

const STATIC_PUBLIC_ROUTES = {
  '/': DEFAULT_SEO,
  '/products': {
    title: 'All Grocery & Wholesale Products — Ganesh Trades',
    description:
      'Browse fresh rice, grains, dal, pulses, spices, cooking oil, ghee, sugar, jaggery, dry fruits, and daily essentials at Ganesh Trades.',
    canonical: `${SITE_URL}/products`,
    robots: INDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  },
  '/contact': {
    title: 'Contact & Grievance Redressal — Ganesh Trades',
    description:
      'Contact Ganesh Trades for grocery orders, wholesale enquiries, deliveries, refunds, or customer support on +91 80104 12539 or info@ganeshtrades.com.',
    canonical: `${SITE_URL}/contact`,
    robots: INDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  },
  '/privacy-policy': {
    title: 'Privacy Policy — Ganesh Trades',
    description: 'Read how Ganesh Trades collects, uses, and protects your personal data under the DPDP Act, 2023.',
    canonical: `${SITE_URL}/privacy-policy`,
    robots: INDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  },
  '/terms': {
    title: 'Terms of Service — Ganesh Trades',
    description: 'Read the Terms of Service for shopping and ordering groceries from Ganesh Trades.',
    canonical: `${SITE_URL}/terms`,
    robots: INDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  },
  '/refund-policy': {
    title: 'Refund & Cancellation Policy — Ganesh Trades',
    description: 'Learn about order cancellations, grocery returns, and refunds at Ganesh Trades.',
    canonical: `${SITE_URL}/refund-policy`,
    robots: INDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  },
  '/shipping-policy': {
    title: 'Shipping & Delivery Policy — Ganesh Trades',
    description: 'Check Ganesh Trades local delivery radius, instant delivery, and scheduled delivery slots.',
    canonical: `${SITE_URL}/shipping-policy`,
    robots: INDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  },
};

const PRIVATE_ROUTE_TITLES = [
  { prefix: '/login', title: 'Login — Ganesh Trades' },
  { prefix: '/register', title: 'Register — Ganesh Trades' },
  { prefix: '/forgot-password', title: 'Forgot Password — Ganesh Trades' },
  { prefix: '/cart', title: 'Shopping Cart — Ganesh Trades' },
  { prefix: '/orders', title: 'My Orders — Ganesh Trades' },
  { prefix: '/product-requests', title: 'My Product Requests — Ganesh Trades' },
  { prefix: '/profile', title: 'My Profile — Ganesh Trades' },
  { prefix: '/admin', title: 'Admin Dashboard — Ganesh Trades' },
  { prefix: '/manager', title: 'Manager Dashboard — Ganesh Trades' },
  { prefix: '/worker', title: 'Delivery Staff Portal — Ganesh Trades' },
];

export function normalizePathname(pathname = '/') {
  if (!pathname || pathname === '/') return '/';
  const cleaned = pathname.replace(/\/+$/, '');
  return cleaned || '/';
}

export function getRouteSeo(pathname = '/') {
  const path = normalizePathname(pathname);

  if (STATIC_PUBLIC_ROUTES[path]) {
    return STATIC_PUBLIC_ROUTES[path];
  }

  if (path.startsWith('/products/')) {
    return {
      title: 'Product Details — Ganesh Trades',
      description: 'View product pricing, wholesale rates, and stock availability on Ganesh Trades.',
      canonical: `${SITE_URL}${path}`,
      robots: INDEX_ROBOTS,
      ogType: 'product',
      image: DEFAULT_IMAGE,
    };
  }

  const privateMatch = PRIVATE_ROUTE_TITLES.find(
    (entry) => path === entry.prefix || path.startsWith(`${entry.prefix}/`)
  );
  if (privateMatch) {
    return {
      title: privateMatch.title,
      description: DEFAULT_SEO.description,
      canonical: `${SITE_URL}${path}`,
      robots: NOINDEX_ROBOTS,
      ogType: 'website',
      image: DEFAULT_IMAGE,
    };
  }

  return {
    title: 'Page Not Found — Ganesh Trades',
    description: DEFAULT_SEO.description,
    canonical: `${SITE_URL}/`,
    robots: NOINDEX_ROBOTS,
    ogType: 'website',
    image: DEFAULT_IMAGE,
  };
}

function upsertMeta(attrName, attrValue, content) {
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(href) {
  let link = document.head.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function upsertJsonLd(jsonLd) {
  const existing = document.head.querySelector('script#gt-dynamic-jsonld');
  if (!jsonLd) {
    if (existing) existing.remove();
    return;
  }
  const script = existing || document.createElement('script');
  script.id = 'gt-dynamic-jsonld';
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify(jsonLd);
  if (!existing) {
    document.head.appendChild(script);
  }
}

export function applySeo(options = {}) {
  if (typeof document === 'undefined' || !document.head) return;

  const {
    title = DEFAULT_SEO.title,
    description = DEFAULT_SEO.description,
    canonical = DEFAULT_SEO.canonical,
    robots = INDEX_ROBOTS,
    ogType = 'website',
    image = DEFAULT_IMAGE,
    jsonLd = null,
  } = options;

  document.title = title;
  upsertMeta('name', 'description', description);
  upsertMeta('name', 'robots', robots);
  upsertCanonical(canonical);

  upsertMeta('property', 'og:type', ogType);
  upsertMeta('property', 'og:site_name', SITE_NAME);
  upsertMeta('property', 'og:title', title);
  upsertMeta('property', 'og:description', description);
  upsertMeta('property', 'og:url', canonical);
  upsertMeta('property', 'og:image', image);

  upsertMeta('name', 'twitter:card', 'summary_large_image');
  upsertMeta('name', 'twitter:title', title);
  upsertMeta('name', 'twitter:description', description);
  upsertMeta('name', 'twitter:image', image);

  upsertJsonLd(jsonLd);
}
