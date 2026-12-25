import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtureServer } from '@qa/fixture-site';
import { RunScopeSchema } from '@qa/contracts';
import { runDiscovery } from './crawler.js';

describe('@qa/discovery crawler integration against fixture-site', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it('EXACT_URL visits only the requested page with no recursion', async () => {
    const scope = RunScopeSchema.parse({
      mode: 'EXACT_URL',
      seeds: [`${baseUrl}/about`],
      allowedOrigins: [baseUrl],
    });
    const res = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope,
      egressPolicy: { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] },
    });
    expect(res.pages).toHaveLength(1);
    expect(res.pages[0]?.requestedUrl).toBe(`${baseUrl}/about`);
    expect(res.pages[0]?.disposition).toBe('eligible');
  });

  it('FULL_SITE discovers static, SPA-rendered, sitemap orphan, 404, robots-blocked, and stops at maxPages', async () => {
    const scope = RunScopeSchema.parse({
      mode: 'FULL_SITE',
      seeds: [`${baseUrl}/`],
      allowedOrigins: [baseUrl],
      maxPages: 12,
      maxDepth: 4,
    });
    const res = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope,
      egressPolicy: { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] },
    });

    const byPath = new Map(res.pages.map((p) => [new URL(p.requestedUrl).pathname + new URL(p.requestedUrl).search, p]));
    expect(byPath.get('/')?.disposition).toBe('eligible');
    expect(byPath.get('/about')?.disposition).toBe('eligible');
    expect(byPath.get('/spa')?.disposition).toBe('eligible');
    expect(byPath.get('/spa-sub')?.disposition).toBe('eligible'); // JS-rendered link!
    expect(byPath.get('/orphan')?.disposition).toBe('eligible'); // Sitemap-only!
    expect(byPath.get('/missing')?.disposition).toBe('unreachable'); // 404!
    expect(byPath.get('/private-robots')?.disposition).toBe('blocked_robots'); // robots.txt!
    expect(byPath.get('/redirect-external')?.disposition).toBe('out_of_scope'); // external redirect!
    expect(res.budgetTruncated).toBe(true); // /trap pagination hit maxPages=12!
  }, 30000);

  it('AUTHENTICATED logs into fixture and accesses /account', async () => {
    const scope = RunScopeSchema.parse({
      mode: 'URL_LIST',
      selectedPageUrls: [`${baseUrl}/account`],
      allowedOrigins: [baseUrl],
    });
    const res = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope,
      egressPolicy: { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] },
      authConfig: {
        roleLabel: 'member',
        loginUrl: `${baseUrl}/login`,
        usernameSelector: '#username',
        passwordSelector: '#password',
        submitSelector: 'button[type="submit"]',
        loggedInMarkerSelector: '[data-testid="logged-in-user"]',
        username: 'testuser',
        password: process.env.QA_FIXTURE_INPUT!,
      },
    });
    expect(res.authVerified).toBe(true);
    expect(res.pages[0]?.disposition).toBe('eligible');
    expect(res.pages[0]?.title).toBe('Account');
  }, 20000);

  it('HOME_ONLY, SITEMAP, and INVENTORY_SELECTION scopes match exact expected page sets', async () => {
    const egressPolicy = { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] };

    const homeRes = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope: RunScopeSchema.parse({ mode: 'HOME_ONLY', seeds: [`${baseUrl}/`], allowedOrigins: [baseUrl] }),
      egressPolicy,
    });
    expect(homeRes.pages).toHaveLength(1);
    expect(homeRes.edges.length).toBeGreaterThan(0); // links inspected, not crawled

    const sitemapRes = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope: RunScopeSchema.parse({ mode: 'SITEMAP', seeds: [], allowedOrigins: [baseUrl] }),
      egressPolicy,
    });
    const smPaths = sitemapRes.pages.map((p) => new URL(p.requestedUrl).pathname).sort();
    expect(smPaths).toEqual(['/', '/about', '/help', '/orphan', '/products']);

    const selectedSitemap = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope: RunScopeSchema.parse({
        mode: 'SITEMAP', seeds: [`${baseUrl}/help-sitemap.xml`], allowedOrigins: [baseUrl],
      }),
      egressPolicy,
    });
    expect(selectedSitemap.sitemapErrors).toEqual([]);
    expect(selectedSitemap.pages.map((p) => new URL(p.requestedUrl).pathname)).toEqual(['/help']);
    expect(selectedSitemap.pages[0]?.referringUrl).toBe(`${baseUrl}/help-sitemap.xml`);

    const invRes = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope: RunScopeSchema.parse({
        mode: 'INVENTORY_SELECTION',
        seeds: [`${baseUrl}/products`],
        selectedPageUrls: [`${baseUrl}/about`, `${baseUrl}/help`],
        allowedOrigins: [baseUrl],
      }),
      egressPolicy,
    });
    expect(invRes.pages.map((p) => new URL(p.requestedUrl).pathname).sort()).toEqual(['/about', '/help']);
  }, 30000);

  it('never falls back to seed navigation for an empty inventory selection', async () => {
    const result = await runDiscovery({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      scope: RunScopeSchema.parse({
        mode: 'INVENTORY_SELECTION',
        seeds: [`${baseUrl}/about`],
        allowedOrigins: [baseUrl],
      }),
      egressPolicy: { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] },
    });
    expect(result.pages).toEqual([]);
    expect(result.edges).toEqual([]);
  });
});
