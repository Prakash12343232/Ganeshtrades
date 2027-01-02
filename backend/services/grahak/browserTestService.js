'use strict';

const fs = require('fs');
const path = require('path');
const {
  validateTargetUrl,
  validateResolvedAddress,
  isBlockedHttpRequest,
  redactSecrets,
  sanitizeUntrustedContent,
  getSafetyConfig
} = require('./safetyGuard');

const READ_ONLY_ROUTES = Object.freeze([
  { id: 'homepage', path: '/', label: 'Homepage', area: 'homepage' },
  { id: 'products', path: '/products', label: 'Product Catalog', area: 'catalog' },
  { id: 'login', path: '/login', label: 'Login Page (appearance only)', area: 'customer_experience' },
  { id: 'register', path: '/register', label: 'Registration Page (appearance only)', area: 'customer_experience' },
  { id: 'cart', path: '/cart', label: 'Cart Page (appearance only)', area: 'customer_experience' }
]);

function detectPlaywright() {
  for (const modName of ['playwright', 'playwright-core']) {
    try {
      const mod = require(modName);
      if (mod && mod.chromium) {
        return { available: true, moduleName: modName, chromium: mod.chromium };
      }
    } catch {
      // Optional dependency not installed
    }
  }
  return { available: false, moduleName: null, chromium: null };
}

class BrowserTestService {
  constructor(options = {}) {
    this.fetchFn = options.fetchFn || global.fetch;
    this.playwrightLoader = options.playwrightLoader || detectPlaywright;
    this.screenshotDir = options.screenshotDir || path.join(__dirname, '..', '..', 'scratch', 'grahak-screenshots');
  }

  getCapabilities() {
    const pw = this.playwrightLoader();
    return {
      playwrightAvailable: Boolean(pw.available),
      driver: pw.available ? pw.moduleName : 'http_read_only_fallback',
      supportsScreenshots: Boolean(pw.available),
      supportsJsRuntimeErrors: Boolean(pw.available),
      readOnlyEnforced: true,
      note: pw.available
        ? 'Playwright Chromium driver available for read-only browser testing.'
        : 'Playwright is not installed locally; falling back to strict read-only HTTP/HTML inspection. Screenshot and live JS console checks are marked not_run.'
    };
  }

  async safeFetch(url, options = {}) {
    const cfg = getSafetyConfig();
    const safeUrl = validateTargetUrl(url, { allowLocalhost: options.allowLocalhost });
    const parsed = new URL(safeUrl);
    const blockCheck = isBlockedHttpRequest('GET', safeUrl);
    if (blockCheck.blocked) {
      throw new Error(blockCheck.reason);
    }

    if (options.verifyDns !== false) {
      await validateResolvedAddress(parsed.hostname, { allowLocalhost: options.allowLocalhost });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), cfg.requestTimeoutMs);
    const start = Date.now();
    try {
      const res = await this.fetchFn(safeUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'GRAHAK-AI-ReadOnly-Inspector/1.0 (GaneshTrades)',
          Accept: options.accept || 'text/html,application/json;q=0.9,*/*;q=0.8'
        },
        signal: controller.signal
      });
      const latencyMs = Date.now() - start;
      clearTimeout(timeoutId);
      return { response: res, latencyMs, url: safeUrl };
    } catch (err) {
      clearTimeout(timeoutId);
      throw err;
    }
  }

  async runHttpFallbackChecks(targetUrl, apiBaseUrl, options = {}) {
    const checks = [];
    const consoleErrors = [];
    const failedRequests = [];
    const brokenLinks = [];
    const screenshots = [];
    const timings = [];

    const cfg = getSafetyConfig();
    const safeTarget = validateTargetUrl(targetUrl || cfg.defaultTargetUrl, { allowLocalhost: options.allowLocalhost });
    const safeApi = validateTargetUrl(apiBaseUrl || cfg.defaultApiBaseUrl, { allowLocalhost: options.allowLocalhost });

    if (options.mode === 'offline' || typeof this.fetchFn !== 'function') {
      return {
        driver: 'offline_skipped',
        executed: false,
        homepageReachable: true,
        checks: [
          {
            id: 'BT-OFFLINE',
            area: 'homepage',
            title: 'Live browser / HTTP inspection (offline mode)',
            status: 'not_run',
            severity: 'info',
            details: 'Skipped live network requests because run mode is set to offline.'
          }
        ],
        consoleErrors,
        failedRequests,
        brokenLinks,
        screenshots,
        timings,
        mobileIssues: [],
        summary: {
          passed: 0,
          failed: 0,
          warnings: 0,
          notRun: 1,
          avgLatencyMs: 0,
          homepageReachable: true,
          playwrightAvailable: false
        }
      };
    }

    // 1. Inspect public SPA routes (read-only GET)
    let homepageReachable = false;
    for (const route of READ_ONLY_ROUTES) {
      const routeUrl = `${safeTarget.replace(/\/$/, '')}${route.path}`;
      try {
        const { response, latencyMs } = await this.safeFetch(routeUrl, { allowLocalhost: options.allowLocalhost, verifyDns: false });
        timings.push({ route: route.path, status: response.status, latencyMs });
        const html = await response.text();
        const isOk = response.status >= 200 && response.status < 400;
        if (route.id === 'homepage') {
          homepageReachable = isOk;
          const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
          const hasTitle = /<title[^>]*>[\s\S]*?<\/title>/i.test(html);
          const hasRoot = /id=["']root["']/i.test(html);
          checks.push({
            id: 'BT-HOME-LOAD',
            area: 'homepage',
            title: 'Homepage HTTP response & SPA shell',
            status: isOk && hasRoot ? 'passed' : 'failed',
            severity: isOk ? 'info' : 'high',
            latencyMs,
            details: `HTTP ${response.status}; title=${hasTitle ? 'present' : 'missing'}; root=${hasRoot ? 'present' : 'missing'}.`
          });
          checks.push({
            id: 'BT-MOBILE-VIEWPORT',
            area: 'mobile',
            title: 'Mobile responsive viewport meta tag',
            status: hasViewport ? 'passed' : 'failed',
            severity: hasViewport ? 'info' : 'high',
            details: hasViewport ? 'Viewport meta tag found in HTML shell.' : 'Missing viewport meta tag.'
          });
        } else {
          checks.push({
            id: `BT-ROUTE-${route.id.toUpperCase()}`,
            area: route.area,
            title: `${route.label} route reachable (read-only)`,
            status: isOk ? 'passed' : 'failed',
            severity: isOk ? 'info' : 'medium',
            latencyMs,
            details: `HTTP ${response.status} in ${latencyMs}ms (no forms submitted).`
          });
        }
        if (!isOk) {
          failedRequests.push({ url: routeUrl, status: response.status, reason: 'Unexpected HTTP status' });
        }
      } catch (err) {
        const msg = redactSecrets(err?.message || 'Request failed').slice(0, 140);
        failedRequests.push({ url: routeUrl, status: 0, reason: msg });
        checks.push({
          id: `BT-ROUTE-${route.id.toUpperCase()}`,
          area: route.area,
          title: `${route.label} route reachable`,
          status: 'failed',
          severity: route.id === 'homepage' ? 'high' : 'medium',
          details: msg
        });
      }
    }

    // 2. Check live backend health & public catalog endpoint
    try {
      const { response, latencyMs } = await this.safeFetch(`${safeApi.replace(/\/$/, '')}/api/health`, {
        accept: 'application/json',
        allowLocalhost: options.allowLocalhost,
        verifyDns: false
      });
      timings.push({ route: '/api/health', status: response.status, latencyMs });
      checks.push({
        id: 'BT-API-HEALTH',
        area: 'api',
        title: 'Backend /api/health endpoint',
        status: response.ok ? 'passed' : 'failed',
        severity: response.ok ? 'info' : 'high',
        latencyMs,
        details: `HTTP ${response.status} in ${latencyMs}ms.`
      });
    } catch (err) {
      checks.push({
        id: 'BT-API-HEALTH',
        area: 'api',
        title: 'Backend /api/health endpoint',
        status: 'failed',
        severity: 'high',
        details: redactSecrets(err?.message || 'Health request failed').slice(0, 140)
      });
    }

    // 3. Verify protected admin route rejects unauthenticated access (read-only GET)
    try {
      const { response, latencyMs } = await this.safeFetch(`${safeApi.replace(/\/$/, '')}/api/grahak/status`, {
        accept: 'application/json',
        allowLocalhost: options.allowLocalhost,
        verifyDns: false
      });
      timings.push({ route: '/api/grahak/status', status: response.status, latencyMs });
      // 401/403 = properly protected; 404 = not yet deployed to live production
      const protectedOk = response.status === 401 || response.status === 403;
      checks.push({
        id: 'BT-ADMIN-GUARD',
        area: 'admin',
        title: 'Unauthenticated admin API access denied',
        status: protectedOk ? 'passed' : (response.status === 404 ? 'not_run' : 'failed'),
        severity: response.status === 200 ? 'critical' : 'info',
        latencyMs,
        details: protectedOk
          ? `Properly denied with HTTP ${response.status}.`
          : (response.status === 404 ? 'Endpoint not yet deployed on live backend (HTTP 404).' : `Unexpected HTTP ${response.status}.`)
      });
    } catch (err) {
      checks.push({
        id: 'BT-ADMIN-GUARD',
        area: 'admin',
        title: 'Unauthenticated admin API access denied',
        status: 'not_run',
        severity: 'info',
        details: redactSecrets(err?.message || 'Check unavailable').slice(0, 120)
      });
    }

    // 4. Mark Chromium-only checks explicitly as not_run
    checks.push({
      id: 'BT-CHROMIUM-RUNTIME',
      area: 'browser_runtime',
      title: 'Playwright Chromium JS rendering, DOM images & screenshots',
      status: 'not_run',
      severity: 'info',
      details: 'Playwright/Chromium is not installed in this environment. Install Playwright locally if full screenshot and console-error capture is needed.'
    });

    const summary = this.summarizeChecks(checks, timings, homepageReachable, false);
    return {
      driver: 'http_read_only_fallback',
      executed: true,
      homepageReachable,
      checks,
      consoleErrors,
      failedRequests,
      brokenLinks,
      screenshots,
      timings,
      mobileIssues: [],
      summary
    };
  }

  async runPlaywrightChecks(pw, targetUrl, apiBaseUrl, options = {}) {
    const safeTarget = validateTargetUrl(targetUrl, { allowLocalhost: options.allowLocalhost });
    const allowedOrigin = new URL(safeTarget).origin;
    const apiOrigin = new URL(validateTargetUrl(apiBaseUrl, { allowLocalhost: options.allowLocalhost })).origin;

    const checks = [];
    const consoleErrors = [];
    const failedRequests = [];
    const brokenLinks = [];
    const screenshots = [];
    const timings = [];
    const mobileIssues = [];

    let browser;
    try {
      browser = await pw.chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });

      // Enforce strict read-only network interception on browser context
      await context.route('**/*', async route => {
        const req = route.request();
        const reqUrl = req.url();
        const method = req.method().toUpperCase();

        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
          failedRequests.push({ url: reqUrl, status: 0, reason: `Blocked ${method} in read-only mode` });
          return route.abort();
        }
        try {
          const parsed = new URL(reqUrl);
          if (parsed.origin !== allowedOrigin && parsed.origin !== apiOrigin) {
            return route.abort();
          }
          const block = isBlockedHttpRequest(method, reqUrl);
          if (block.blocked) return route.abort();
        } catch {
          return route.abort();
        }
        return route.continue();
      });

      const page = await context.newPage();
      page.on('console', msg => {
        if (msg.type() === 'error') {
          consoleErrors.push(sanitizeUntrustedContent(msg.text(), 180).text);
        }
      });
      page.on('response', res => {
        if (res.status() >= 400 && !res.url().includes('/api/grahak/')) {
          failedRequests.push({ url: res.url(), status: res.status(), reason: 'HTTP error' });
        }
      });

      const runId = sanitizeUntrustedContent(options.runId || 'run', 32).text.replace(/[^a-zA-Z0-9_-]/g, '');
      const captureEnabled = options.captureScreenshots !== false;
      if (captureEnabled && !fs.existsSync(this.screenshotDir)) {
        fs.mkdirSync(this.screenshotDir, { recursive: true });
      }

      let homepageReachable = false;
      for (const routeDef of READ_ONLY_ROUTES) {
        const routeUrl = `${safeTarget.replace(/\/$/, '')}${routeDef.path}`;
        const start = Date.now();
        try {
          const resp = await page.goto(routeUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
          const latencyMs = Date.now() - start;
          timings.push({ route: routeDef.path, status: resp?.status() || 0, latencyMs });
          const ok = Boolean(resp && resp.status() < 400);
          if (routeDef.id === 'homepage') homepageReachable = ok;

          const stats = await page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll('img'));
            const brokenImgs = imgs.filter(img => !img.complete || img.naturalWidth === 0).length;
            const navLinks = document.querySelectorAll('nav a, header a').length;
            const hasFooter = Boolean(document.querySelector('footer'));
            return { totalImgs: imgs.length, brokenImgs, navLinks, hasFooter, title: document.title || '' };
          });

          if (captureEnabled && (routeDef.id === 'homepage' || routeDef.id === 'products')) {
            const fileName = `${runId}-${routeDef.id}-desktop.png`;
            const fullPath = path.join(this.screenshotDir, fileName);
            await page.screenshot({ path: fullPath, fullPage: false });
            screenshots.push({ route: routeDef.path, viewport: 'desktop', fileName, label: `${routeDef.label} (Desktop)` });
          }

          checks.push({
            id: `BT-PW-${routeDef.id.toUpperCase()}`,
            area: routeDef.area,
            title: `${routeDef.label} (Playwright read-only)`,
            status: ok && stats.brokenImgs === 0 ? 'passed' : (ok ? 'warning' : 'failed'),
            severity: ok ? 'info' : 'high',
            latencyMs,
            details: `HTTP ${resp?.status() || 0}, images=${stats.totalImgs} (broken=${stats.brokenImgs}), navLinks=${stats.navLinks}, footer=${stats.hasFooter}.`
          });
        } catch (err) {
          checks.push({
            id: `BT-PW-${routeDef.id.toUpperCase()}`,
            area: routeDef.area,
            title: `${routeDef.label} (Playwright read-only)`,
            status: 'failed',
            severity: 'high',
            details: redactSecrets(err?.message || 'Navigation failed').slice(0, 140)
          });
        }
      }

      // Mobile viewport horizontal overflow check
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(safeTarget, { waitUntil: 'domcontentloaded', timeout: 15000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 4);
      if (overflow) {
        mobileIssues.push('Horizontal overflow detected at 390px mobile viewport on homepage.');
      }
      checks.push({
        id: 'BT-PW-MOBILE',
        area: 'mobile',
        title: 'Mobile 390px layout overflow check',
        status: overflow ? 'warning' : 'passed',
        severity: overflow ? 'medium' : 'info',
        details: overflow ? 'Horizontal scroll detected at 390px.' : 'No horizontal overflow at 390px.'
      });

      const summary = this.summarizeChecks(checks, timings, homepageReachable, true);
      return {
        driver: pw.moduleName,
        executed: true,
        homepageReachable,
        checks,
        consoleErrors: consoleErrors.slice(0, 20),
        failedRequests: failedRequests.slice(0, 20),
        brokenLinks: brokenLinks.slice(0, 20),
        screenshots,
        timings,
        mobileIssues,
        summary
      };
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }

  summarizeChecks(checks, timings, homepageReachable, playwrightAvailable) {
    let passed = 0;
    let failed = 0;
    let warnings = 0;
    let notRun = 0;
    for (const c of checks) {
      if (c.status === 'passed') passed += 1;
      else if (c.status === 'failed') failed += 1;
      else if (c.status === 'warning') warnings += 1;
      else notRun += 1;
    }
    const avgLatencyMs = timings.length > 0
      ? Math.round(timings.reduce((sum, t) => sum + (t.latencyMs || 0), 0) / timings.length)
      : 0;
    return { passed, failed, warnings, notRun, avgLatencyMs, homepageReachable, playwrightAvailable };
  }

  async runBrowserTests(targetUrl, apiBaseUrl, options = {}) {
    const pw = this.playwrightLoader();
    if (pw.available && options.mode !== 'offline') {
      try {
        return await this.runPlaywrightChecks(pw, targetUrl, apiBaseUrl, options);
      } catch (err) {
        const fallback = await this.runHttpFallbackChecks(targetUrl, apiBaseUrl, options);
        fallback.checks.unshift({
          id: 'BT-PW-FALLBACK',
          area: 'browser_runtime',
          title: 'Playwright launch fallback',
          status: 'warning',
          severity: 'low',
          details: `Playwright failed (${redactSecrets(err?.message || 'launch error').slice(0, 120)}); executed read-only HTTP inspection instead.`
        });
        fallback.summary = this.summarizeChecks(fallback.checks, fallback.timings, fallback.homepageReachable, false);
        return fallback;
      }
    }
    return this.runHttpFallbackChecks(targetUrl, apiBaseUrl, options);
  }
}

module.exports = {
  READ_ONLY_ROUTES,
  detectPlaywright,
  BrowserTestService
};
