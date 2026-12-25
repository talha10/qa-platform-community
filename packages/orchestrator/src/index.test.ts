import { describe, expect, it } from 'vitest';
import { deriveRunTerminalStatus } from './index.js';

describe('@qa/orchestrator', () => {
  it('derives terminal run status truthfully without faking completion', () => {
    expect(
      deriveRunTerminalStatus({
        totalJobs: 10,
        succeeded: 10,
        failed: 0,
        skipped: 0,
        cancelled: 0,
        leaseExpired: 0,
        budgetTruncated: false,
        cancelRequested: false,
      }),
    ).toBe('completed');

    expect(
      deriveRunTerminalStatus({
        totalJobs: 10,
        succeeded: 8,
        failed: 2,
        skipped: 0,
        cancelled: 0,
        leaseExpired: 0,
        budgetTruncated: false,
        cancelRequested: false,
      }),
    ).toBe('partial');

    expect(
      deriveRunTerminalStatus({
        totalJobs: 10,
        succeeded: 10,
        failed: 0,
        skipped: 0,
        cancelled: 0,
        leaseExpired: 0,
        budgetTruncated: true,
        cancelRequested: false,
      }),
    ).toBe('partial');

    expect(
      deriveRunTerminalStatus({
        totalJobs: 5,
        succeeded: 0,
        failed: 5,
        skipped: 0,
        cancelled: 0,
        leaseExpired: 0,
        budgetTruncated: false,
        cancelRequested: false,
      }),
    ).toBe('failed');

    expect(
      deriveRunTerminalStatus({
        totalJobs: 5,
        succeeded: 2,
        failed: 0,
        skipped: 0,
        cancelled: 3,
        leaseExpired: 0,
        budgetTruncated: false,
        cancelRequested: true,
      }),
    ).toBe('cancelled');
  });
});
