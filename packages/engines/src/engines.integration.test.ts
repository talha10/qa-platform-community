import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserProfile } from '@qa/contracts';
import { LocalEvidenceStore } from '@qa/evidence';
import { createFixtureServer } from '@qa/fixture-site';
import { ENGINE_REGISTRY } from './index.js';

const MOBILE_PROFILE: BrowserProfile = {
  id: 'mobile-390',
  name: 'Mobile 390x844',
  browser: 'chromium',
  viewport: { width: 390, height: 844 },
  orientation: 'portrait',
  isMobile: true,
  deviceScaleFactor: 2,
  emulationLabel: 'emulated',
};

const DESKTOP_PROFILE: BrowserProfile = {
  id: 'desktop-1920',
  name: 'Desktop 1920x1080',
  browser: 'chromium',
  viewport: { width: 1920, height: 1080 },
  orientation: 'landscape',
  isMobile: false,
  deviceScaleFactor: 1,
  emulationLabel: 'emulated',
};

describe('@qa/engines real adapter integration tests', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';
  let evidenceDir = '';
  let store: LocalEvidenceStore;

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-eng-ev-'));
    store = new LocalEvidenceStore(evidenceDir);
  });

  afterAll(async () => {
    await fixture.stop();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  const makeCtx = () => ({
    orgId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    jobId: '33333333-3333-4333-8333-333333333333',
    evidenceStore: store,
    egressPolicy: { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] },
  });

  it('playwright_health detects 404 on /missing and passes on /about', async () => {
    const res404 = await ENGINE_REGISTRY.playwright_health.run(makeCtx(), {
      pageUrl: `${baseUrl}/missing`,
      profile: DESKTOP_PROFILE,
    });
    expect(res404.outcome).toBe('failed_checks');
    expect(res404.observations.some((o) => o.ruleId === 'health-http-error-status')).toBe(true);

    const resOk = await ENGINE_REGISTRY.playwright_health.run(makeCtx(), {
      pageUrl: `${baseUrl}/about`,
      profile: DESKTOP_PROFILE,
    });
    expect(resOk.outcome).toBe('passed');
  }, 30000);

  it('broken_links detects /missing from /', async () => {
    const res = await ENGINE_REGISTRY.broken_links.run(makeCtx(), {
      pageUrl: `${baseUrl}/`,
      profile: DESKTOP_PROFILE,
      outgoingLinks: [
        { targetUrl: `${baseUrl}/missing`, anchorText: 'Broken Page Link' },
        { targetUrl: `${baseUrl}/missing`, anchorText: 'Repeated Broken Link' },
        { targetUrl: `${baseUrl}/about`, anchorText: 'About' },
      ],
    });
    expect(res.outcome).toBe('failed_checks');
    expect(res.observations).toHaveLength(1);
    expect(res.observations[0]?.actual).toContain('2 link occurrence(s)');
  });

  it('axe_a11y detects missing img alt on /products', async () => {
    const res = await ENGINE_REGISTRY.axe_a11y.run(makeCtx(), {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_PROFILE,
    });
    expect(res.outcome).toBe('failed_checks');
    expect(res.observations.some((o) => o.ruleId === 'axe-image-alt')).toBe(true);
  }, 20000);

  it('responsive_dom detects overflow on /products mobile and ignores intentional scroll on /', async () => {
    const homeRes = await ENGINE_REGISTRY.responsive_dom.run(makeCtx(), {
      pageUrl: `${baseUrl}/`,
      profile: MOBILE_PROFILE,
    });
    expect(homeRes.outcome).toBe('passed'); // intentional scroll container ignored!

    const prodRes = await ENGINE_REGISTRY.responsive_dom.run(makeCtx(), {
      pageUrl: `${baseUrl}/products`,
      profile: MOBILE_PROFILE,
    });
    expect(prodRes.outcome).toBe('failed_checks');
    expect(prodRes.observations.some((o) => o.ruleId === 'responsive-horizontal-overflow')).toBe(true);
    expect(prodRes.evidenceIds.length).toBeGreaterThan(0);
  }, 30000);

  it('lighthouse runs real local audit on /about and returns lab metrics', async () => {
    const res = await ENGINE_REGISTRY.lighthouse.run(makeCtx(), {
      pageUrl: `${baseUrl}/about`,
      profile: DESKTOP_PROFILE,
    });
    expect(['passed', 'failed_checks']).toContain(res.outcome);
    expect(res.metrics.some((m) => m.name === 'lighthouse_performance_score')).toBe(true);
    expect(res.metrics.every((m) => m.labVsField === 'lab')).toBe(true);
  }, 60000);
});
