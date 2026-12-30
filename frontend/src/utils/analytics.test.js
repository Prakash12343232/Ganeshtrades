import { describe, it, expect, beforeEach } from 'vitest';
import { initCloudflareAnalytics, CF_BEACON_URL } from './analytics';

describe('initCloudflareAnalytics', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
  });

  it('does nothing when token is empty', () => {
    expect(initCloudflareAnalytics('')).toBe(false);
    expect(document.querySelector('script[data-cf-beacon]')).toBeNull();
  });

  it('injects cookie-free Cloudflare beacon script once when token is provided', () => {
    expect(initCloudflareAnalytics('cf_test_token_123')).toBe(true);
    expect(initCloudflareAnalytics('cf_test_token_123')).toBe(true);

    const scripts = document.querySelectorAll('script[data-cf-beacon]');
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(CF_BEACON_URL);
    expect(scripts[0].getAttribute('data-cf-beacon')).toBe('{"token":"cf_test_token_123"}');
    expect(scripts[0].defer).toBe(true);
  });
});
