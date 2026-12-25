import type { AuditResultRecord } from './audit-detail.js';

export function reportExecutionOutcome(
  jobState: string,
  result?: Pick<AuditResultRecord, 'outcome' | 'diagnostic_code' | 'engine_id'>,
  evidence?: { visualState?: string; measuredPerformance?: boolean },
): string {
  if (!result) {
    switch (jobState) {
      case 'pending': case 'leased': case 'executing': return 'pending';
      case 'failed': case 'lease_expired': return 'error';
      case 'succeeded': return 'legacy_incomplete';
      default: return jobState;
    }
  }
  if (result.diagnostic_code === 'engine_unavailable') return 'unavailable';
  if (result.diagnostic_code === 'missing_baseline') return 'missing_baseline';
  if (!['passed', 'failed_checks'].includes(result.outcome)) return result.outcome;

  if (result.engine_id === 'visual_regression') return evidence?.visualState ?? 'legacy_incomplete';
  if (['lighthouse', 'sitespeed_perf', 'playwright_cdp_har'].includes(result.engine_id) && !evidence?.measuredPerformance) {
    return 'legacy_incomplete';
  }
  return result.outcome;
}
