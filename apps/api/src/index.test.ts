import { describe, expect, it } from 'vitest';
import { createApiApp } from './server.js';
import { localDependencyProbe } from './local-dependencies.js';

describe('@qa/api unit', () => {
  it('reports actual dependency versions without claiming a successful live execution', () => {
    for (const name of ['playwright', 'pg'] as const) {
      const result = localDependencyProbe(name);
      expect(result.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(result.qualification).not.toBe('genuinely_qualified');
    }
  });

  it('distinguishes a missing browser from an unreadable dependency', () => {
    expect(localDependencyProbe('playwright', () => ({ version: '1.2.3', ready: false })))
      .toMatchObject({ available: false, installed: true, qualification: 'implemented_pending_binary' });
    expect(localDependencyProbe('pg', () => { throw new Error('private path'); }))
      .toMatchObject({ available: false, installed: false, version: null, qualification: 'unavailable' });
  });

  it('constructs Fastify app instance', () => {
    const { app } = createApiApp({
      pool: {} as never,
      evidenceDir: '.data/evidence-test',
    });
    expect(app).toBeDefined();
  });
});
