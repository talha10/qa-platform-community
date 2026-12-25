import { describe, expect, it } from 'vitest';
import { reportExecutionOutcome } from './execution-outcome.js';

describe('report execution outcomes', () => {
  const result = (outcome: string, engine_id = 'axe_a11y', diagnostic_code: string | null = null) => ({ outcome, engine_id, diagnostic_code });

  it('keeps check failure, execution failure, skip, unsupported and partial outcomes distinct', () => {
    for (const state of ['passed', 'failed_checks', 'error', 'skipped', 'unsupported', 'partial', 'cancelled']) {
      expect(reportExecutionOutcome('succeeded', result(state))).toBe(state);
    }
    expect(reportExecutionOutcome('failed', result('error', 'sitespeed_perf', 'engine_unavailable'))).toBe('unavailable');
    expect(reportExecutionOutcome('lease_expired')).toBe('error');
    expect(reportExecutionOutcome('executing')).toBe('pending');
    expect(reportExecutionOutcome('succeeded')).toBe('legacy_incomplete');
  });

  it('requires measurement provenance and preserves visual diagnostics', () => {
    expect(reportExecutionOutcome('succeeded', result('passed', 'lighthouse'))).toBe('legacy_incomplete');
    expect(reportExecutionOutcome('succeeded', result('failed_checks', 'playwright_cdp_har'), { measuredPerformance: true })).toBe('failed_checks');
    expect(reportExecutionOutcome('succeeded', result('skipped', 'visual_regression', 'missing_baseline'))).toBe('missing_baseline');
    expect(reportExecutionOutcome('failed', result('error', 'visual_regression'), { visualState: 'legacy_incomplete' })).toBe('error');
  });
});
