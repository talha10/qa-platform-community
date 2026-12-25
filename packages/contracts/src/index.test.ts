import { describe, expect, it } from 'vitest';
import { RunPlanSchema, EngineResultSchema, PageRecordSchema } from './index.js';

describe('@qa/contracts', () => {
  it('validates a RunPlan with defaults', () => {
    const parsed = RunPlanSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      orgId: '22222222-2222-4222-8222-222222222222',
      projectId: '33333333-3333-4333-8333-333333333333',
      environmentId: '44444444-4444-4444-8444-444444444444',
      initiatedBy: '55555555-5555-4555-8555-555555555555',
      targetAuthorizationId: '66666666-6666-4666-8666-666666666666',
      scope: {
        mode: 'FULL_SITE',
        seeds: ['http://127.0.0.1:13100/'],
        allowedOrigins: ['http://127.0.0.1:13100'],
      },
      modules: ['playwright_health', 'html_seo'],
      browserProfiles: [
        {
          id: 'desktop-1920',
          name: 'Desktop Chromium 1920x1080',
          viewport: { width: 1920, height: 1080 },
        },
      ],
      configHash: 'abc123',
      createdAt: new Date().toISOString(),
    });
    expect(parsed.scope.maxPages).toBe(100);
    expect(parsed.allowPrivateTargets).toBe(false);
  });

  it('rejects invalid EngineResult outcome', () => {
    expect(() =>
      EngineResultSchema.parse({
        schemaVersion: '1.0',
        engineId: 'html_seo',
        engineVersion: '1.0.0',
        runId: '11111111-1111-4111-8111-111111111111',
        jobId: '22222222-2222-4222-8222-222222222222',
        pageUrl: 'http://127.0.0.1:13100/',
        profileId: null,
        outcome: 'invented_outcome',
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        observations: [],
      }),
    ).toThrow();
  });

  it('validates PageRecord disposition', () => {
    const page = PageRecordSchema.parse({
      inventoryId: '11111111-1111-4111-8111-111111111111',
      requestedUrl: 'http://127.0.0.1:13100/missing',
      normalizedKey: 'anonymous|http://127.0.0.1:13100/missing',
      finalUrl: 'http://127.0.0.1:13100/missing',
      canonicalHint: null,
      title: 'Not Found',
      statusCode: 404,
      mimeType: 'text/html',
      depth: 1,
      discoverySource: 'html_link',
      referringUrl: 'http://127.0.0.1:13100/',
      disposition: 'unreachable',
      reason: 'HTTP 404',
      visitedAt: new Date().toISOString(),
    });
    expect(page.disposition).toBe('unreachable');
  });
});
