import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestAssertion, TestStep } from '@qa/contracts';
import { LocalEvidenceStore } from '@qa/evidence';
import { createFixtureServer } from '@qa/fixture-site';
import { executeFunctionalCase, proposeLocatorHeal } from './index.js';

function classifyFailure(output: {
  failedLocator?: { stepIndex: number; locator: string; pageHtmlSample?: string };
}): 'locator_changed' | 'app_regression' {
  return output.failedLocator?.locator ? 'locator_changed' : 'app_regression';
}

describe('@qa/agent-runtime self-healing integration', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';
  let evidenceDir = '';
  let store: LocalEvidenceStore;

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-heal-ev-'));
    store = new LocalEvidenceStore(evidenceDir);
  });

  afterAll(async () => {
    await fixture.stop();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('classifies changed locator as locator_changed, heals with preserved assertions, and passes after approval', async () => {
    const egressPolicy = {
      allowedOrigins: [baseUrl],
      allowPrivateTargets: true,
      allowedLocalOrigins: [baseUrl],
    };

    const originalSteps: TestStep[] = [
      { action: 'goto', target: '/login', value: '', description: 'Open login' },
      { action: 'fill', target: '#username', value: 'testuser', description: 'Fill username' },
      { action: 'fill', target: '#password', value: process.env.QA_FIXTURE_INPUT!, description: 'Fill password' },
      { action: 'click', target: '#old-submit', value: '', description: 'Click submit button' },
    ];

    const originalAssertions: TestAssertion[] = [
      { type: 'url_contains', target: '', expected: '/account' },
      { type: 'text_visible', target: '', expected: 'Welcome, testuser' },
    ];

    const failedRun = await executeFunctionalCase({
      orgId: 'org-1',
      runId: 'run-heal-1',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      steps: originalSteps,
      assertions: originalAssertions,
      timeoutMs: 2000,
    });

    expect(failedRun.status).toBe('failed');
    expect(failedRun.failedLocator).toBeDefined();
    expect(failedRun.failedLocator?.stepIndex).toBe(3);
    expect(failedRun.failedLocator?.locator).toBe('#old-submit');
    expect(classifyFailure(failedRun)).toBe('locator_changed');

    const proposal = proposeLocatorHeal({
      oldLocator: failedRun.failedLocator!.locator,
      pageHtml: failedRun.failedLocator!.pageHtmlSample ?? '',
      stepDescription: originalSteps[3]!.description,
    });

    expect(proposal).not.toBeNull();
    expect(proposal?.assertionPreserved).toBe(true);
    expect(proposal?.proposedLocator).toBe('button:has-text("Log in")');

    // Approve locator-only heal while strictly preserving original assertions
    const healedSteps = originalSteps.map((step, idx) =>
      idx === failedRun.failedLocator!.stepIndex
        ? { ...step, target: proposal!.proposedLocator }
        : { ...step },
    );
    const preservedAssertions = originalAssertions.map((a) => ({ ...a }));
    expect(preservedAssertions).toEqual(originalAssertions);

    const healedRun = await executeFunctionalCase({
      orgId: 'org-1',
      runId: 'run-heal-2',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      steps: healedSteps,
      assertions: preservedAssertions,
      timeoutMs: 5000,
    });

    expect(healedRun.status).toBe('passed');
    expect(healedRun.errorMessage).toBeNull();
  }, 30000);

  it('classifies genuine application regression as app_regression and does not hide or weaken assertions', async () => {
    const egressPolicy = {
      allowedOrigins: [baseUrl],
      allowPrivateTargets: true,
      allowedLocalOrigins: [baseUrl],
    };

    const steps: TestStep[] = [
      { action: 'goto', target: '/missing', value: '', description: 'Open /missing page' },
    ];

    const assertions: TestAssertion[] = [
      { type: 'title_contains', target: '', expected: 'Recovered Page' },
      { type: 'text_visible', target: '', expected: 'Page Restored' },
    ];

    const regRun = await executeFunctionalCase({
      orgId: 'org-1',
      runId: 'run-reg-1',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      steps,
      assertions,
      timeoutMs: 5000,
    });

    expect(regRun.status).toBe('failed');
    expect(regRun.failedLocator).toBeUndefined();
    expect(regRun.errorMessage).toContain('Assertion failed:');
    expect(classifyFailure(regRun)).toBe('app_regression');
  }, 30000);
});
