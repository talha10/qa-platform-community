import { describe, expect, it } from 'vitest';
import { RUNNER_CAPABILITIES } from './index.js';

describe('@qa/runner unit', () => {
  it('declares Phase 1 capabilities without AI or mobile', () => {
    expect(RUNNER_CAPABILITIES).toContain('playwright_chromium');
    expect(RUNNER_CAPABILITIES).toContain('lighthouse_local');
    expect(RUNNER_CAPABILITIES).not.toContain('android_adb');
  });
});
