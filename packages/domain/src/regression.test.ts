import { describe, expect, it } from 'vitest';
import {
  classifyExecutionFailure,
  compareRunFindings,
  generateRegressionCaseFromFinding,
  type ComparableFinding,
} from './index.js';

describe('@qa/domain regression', () => {
  it('classifies findings across all seven run comparison categories', () => {
    const previous: ComparableFinding[] = [
      { fingerprint: 'fp-known', ruleId: 'meta-desc', lifecycle: 'acknowledged', reproductionCount: 1 },
      { fingerprint: 'fp-recur', ruleId: 'img-alt', lifecycle: 'verified_open', reproductionCount: 1 },
      { fingerprint: 'fp-retest-prev', ruleId: 'h1-missing', lifecycle: 'ready_for_retest' },
      { fingerprint: 'fp-resolved', ruleId: 'broken-link', lifecycle: 'verified_open' },
      { fingerprint: 'fp-reopened', ruleId: 'http-500', lifecycle: 'fixed' },
      { fingerprint: 'fp-inconc-prev', ruleId: 'lcp-budget', lifecycle: 'inconclusive' },
    ];

    const current: ComparableFinding[] = [
      { fingerprint: 'fp-new', ruleId: 'broken-link', lifecycle: 'verified_open', reproductionCount: 1 },
      { fingerprint: 'fp-known', ruleId: 'meta-desc', lifecycle: 'acknowledged', reproductionCount: 1 },
      { fingerprint: 'fp-recur', ruleId: 'img-alt', lifecycle: 'verified_open', reproductionCount: 2 },
      { fingerprint: 'fp-retest-curr', ruleId: 'title-missing', lifecycle: 'ready_for_retest' },
      { fingerprint: 'fp-reopened', ruleId: 'http-500', lifecycle: 'verified_open', reproductionCount: 2 },
      { fingerprint: 'fp-inconc-curr', ruleId: 'cls-budget', lifecycle: 'verified_open', inconclusive: true },
    ];

    const summary = compareRunFindings(current, previous);

    expect(summary.counts).toEqual({
      newly_detected: 1,
      previously_known: 1,
      recurring: 1,
      ready_for_retest: 2,
      resolved: 1,
      reopened: 1,
      inconclusive: 2,
    });

    expect(summary.byCategory.newly_detected.map((i) => i.fingerprint)).toEqual(['fp-new']);
    expect(summary.byCategory.previously_known.map((i) => i.fingerprint)).toEqual(['fp-known']);
    expect(summary.byCategory.recurring.map((i) => i.fingerprint)).toEqual(['fp-recur']);
    expect(summary.byCategory.ready_for_retest.map((i) => i.fingerprint)).toEqual([
      'fp-retest-curr',
      'fp-retest-prev',
    ]);
    expect(summary.byCategory.resolved.map((i) => i.fingerprint)).toEqual(['fp-resolved']);
    expect(summary.byCategory.reopened.map((i) => i.fingerprint)).toEqual(['fp-reopened']);
    expect(summary.byCategory.inconclusive.map((i) => i.fingerprint)).toEqual([
      'fp-inconc-curr',
      'fp-inconc-prev',
    ]);
  });

  it('generates deterministic regression cases from verified findings and retest_recipe', () => {
    const linkCase = generateRegressionCaseFromFinding({
      id: 'f-1',
      fingerprint: 'fp-1',
      ruleId: 'broken-internal-link',
      category: 'links',
      severity: 'high',
      lifecycle: 'verified_open',
      title: 'Broken link /missing returns 404',
      retestRecipe: {
        engineId: 'broken_links',
        ruleId: 'broken-internal-link',
        targetUrl: 'http://127.0.0.1:13100/missing',
        expected: '200',
      },
    });

    expect(linkCase.provenance).toBe('deterministic_planned');
    expect(linkCase.priority).toBe('high');
    expect(linkCase.steps).toEqual([
      {
        action: 'goto',
        target: 'http://127.0.0.1:13100/missing',
        value: '',
        description: 'Navigate to http://127.0.0.1:13100/missing to verify broken-internal-link',
      },
    ]);
    expect(linkCase.assertions).toEqual([
      {
        type: 'status_ok',
        target: 'http://127.0.0.1:13100/missing',
        expected: '200',
      },
    ]);

    const selectorCase = generateRegressionCaseFromFinding({
      ruleId: 'missing-cta',
      category: 'health',
      severity: 'critical',
      lifecycle: 'ready_for_retest',
      title: 'Checkout button missing',
      retestRecipe: {
        targetUrl: 'http://127.0.0.1:13100/products',
        selector: '[data-testid="buy-now"]',
        expected: 'Buy Now',
      },
    });
    expect(selectorCase.priority).toBe('critical');
    expect(selectorCase.assertions).toEqual([
      {
        type: 'element_visible',
        target: '[data-testid="buy-now"]',
        expected: 'Buy Now',
      },
    ]);

    const customRecipeCase = generateRegressionCaseFromFinding({
      ruleId: 'login-flow',
      category: 'health',
      severity: 'medium',
      lifecycle: 'reopened',
      title: 'Login redirect broken',
      retestRecipe: {
        targetUrl: 'http://127.0.0.1:13100/login',
        steps: [
          { action: 'goto', target: '/login', value: '', description: 'Open login' },
          { action: 'click', target: 'button[type="submit"]', value: '', description: 'Submit' },
        ],
        assertions: [{ type: 'url_contains', target: '', expected: '/account' }],
      },
    });
    expect(customRecipeCase.steps).toHaveLength(2);
    expect(customRecipeCase.assertions).toEqual([{ type: 'url_contains', target: '', expected: '/account' }]);
  });

  it('rejects regression case generation for unverified or false_positive findings', () => {
    expect(() =>
      generateRegressionCaseFromFinding({
        ruleId: 'broken-internal-link',
        category: 'links',
        severity: 'low',
        lifecycle: 'false_positive',
        title: 'Ignored',
        retestRecipe: { targetUrl: 'http://127.0.0.1:13100/' },
      }),
    ).toThrow(/false_positive/);
  });

  it('classifies locator failures separately from genuine application regressions', () => {
    expect(
      classifyExecutionFailure({
        status: 'failed',
        failedLocator: { stepIndex: 3, locator: '#old-submit', pageHtmlSample: '<button>Log in</button>' },
        errorMessage: 'locator.click: Timeout 2000ms exceeded',
      }),
    ).toBe('locator_changed');

    expect(
      classifyExecutionFailure({
        status: 'failed',
        errorMessage: 'Assertion failed: Text "Page Restored" not visible',
      }),
    ).toBe('app_regression');
  });
});
