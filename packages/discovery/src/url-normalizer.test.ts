import { describe, expect, it } from 'vitest';
import { buildSemanticKey, isDestructiveUrl, matchesPathScope, normalizePageUrl } from './url-normalizer.js';

describe('@qa/discovery URL normalizer', () => {
  it('strips tracking params and fragments while preserving semantic params', () => {
    const u = normalizePageUrl('https://Example.COM:443/products?utm_source=x&page=2#top');
    expect(u?.toString()).toBe('https://example.com/products?page=2');
    expect(buildSemanticKey(u!, 'anonymous')).toBe('anonymous|https://example.com/products?page=2');
  });

  it('identifies destructive paths and enforces include/exclude paths', () => {
    const logout = normalizePageUrl('http://127.0.0.1:13100/logout')!;
    expect(isDestructiveUrl(logout)).toBe(true);
    expect(matchesPathScope(logout, ['/'], ['/logout'])).toBe(false);
  });
});
