import { describe, expect, it } from 'vitest';
import { analyzeHtmlSeo } from './html-seo.js';

describe('@qa/engines HTML SEO unit rules', () => {
  it('reads decoded attributes, headings and JSON-LD through the same parser', () => {
    const result = analyzeHtmlSeo(
      '<html lang="en"><title>Books &amp; More</title><meta name="description" content="Shelf">' +
      '<link rel="canonical" href="https://example.test/a"><meta name="robots" content="noindex">' +
      '<script type="application/ld+json">{}</script><script type="application/ld+json">{</script>' +
      '<body><h1>One</h1><section><h1>Two</h1></section></body></html>', 'https://example.test/a', 200,
    );
    expect(result).toMatchObject({ title: 'Books & More', h1Count: 2, metaDescription: 'Shelf',
      robotsMeta: 'noindex', canonical: 'https://example.test/a', lang: 'en' });
    expect(result.observations.filter(o => o.ruleId === 'seo-invalid-jsonld')).toHaveLength(1);
  });

  it('detects missing title, meta description, h1, and lang', () => {
    const res = analyzeHtmlSeo('<html><head></head><body><p>Hello</p></body></html>', 'http://example.com/', 200);
    const rules = res.observations.map((o) => o.ruleId);
    expect(rules).toContain('seo-missing-title');
    expect(rules).toContain('seo-missing-meta-description');
    expect(rules).toContain('seo-missing-h1');
    expect(rules).toContain('seo-missing-lang');
  });

  it('passes valid SEO page', () => {
    const res = analyzeHtmlSeo(
      '<html lang="en"><head><title>Valid</title><meta name="description" content="Desc"></head><body><h1>Hi</h1></body></html>',
      'http://example.com/',
      200,
    );
    expect(res.observations).toHaveLength(0);
  });
});
