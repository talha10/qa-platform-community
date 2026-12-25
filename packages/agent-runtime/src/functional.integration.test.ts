import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalEvidenceStore } from '@qa/evidence';
import { createFixtureServer } from '@qa/fixture-site';
import { executeFunctionalCase, planDeterministicCases, runBoundedExplorer } from './index.js';

describe('@qa/agent-runtime functional & explorer integration', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';
  let evidenceDir = '';
  let store: LocalEvidenceStore;

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-func-ev-'));
    store = new LocalEvidenceStore(evidenceDir);
  });

  afterAll(async () => {
    await fixture.stop();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('executes positive and negative functional login cases against fixture-site', async () => {
    const egressPolicy = { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl], allowedPathGroups: [['/']] };

    const passRes = await executeFunctionalCase({
      orgId: 'org-1',
      runId: 'run-1',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      steps: [
        { action: 'goto', target: '/login', value: '', description: 'Open login' },
        { action: 'fill', target: '#username', value: 'testuser', description: 'Username' },
        { action: 'fill', target: '#password', value: process.env.QA_FIXTURE_INPUT!, description: 'Password' },
        { action: 'click', target: 'button[type="submit"]', value: '', description: 'Submit' },
      ],
      assertions: [
        { type: 'url_contains', target: '', expected: '/account' },
        { type: 'text_visible', target: '', expected: 'Welcome, testuser' },
      ],
    });
    expect(passRes.status).toBe('passed');

    const failRes = await executeFunctionalCase({
      orgId: 'org-1',
      runId: 'run-2',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      steps: [
        { action: 'goto', target: '/login', value: '', description: 'Open login' },
        { action: 'fill', target: '#username', value: 'baduser', description: 'Bad username' },
        { action: 'fill', target: '#password', value: 'wrong', description: 'Bad password' },
        { action: 'click', target: 'button[type="submit"]', value: '', description: 'Submit' },
      ],
      assertions: [{ type: 'text_visible', target: '', expected: 'Invalid credentials' }],
    });
    expect(failRes.status).toBe('passed');
  }, 30000);

  it('runs bounded explorer and deterministic planner without AI keys', async () => {
    const egressPolicy = { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl], allowedPathGroups: [['/']] };
    const graph = await runBoundedExplorer({ seedUrl: `${baseUrl}/`, egressPolicy, maxStates: 4 });
    expect(graph.states.length).toBeGreaterThan(0);
    expect(graph.states.length).toBeLessThanOrEqual(4);

    const cases = planDeterministicCases(graph);
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.every((c) => c.provenance === 'deterministic_planned')).toBe(true);
  }, 30000);
});
