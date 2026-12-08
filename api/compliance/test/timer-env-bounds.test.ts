// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every timer millisecond knob (timeout, interval, delay, lock TTL) is capped at MAX_TIMER_MS (2^31-1): Node runs a longer
 * timer after 1 ms (TimeoutOverflowWarning), so a 30-day timeout or interval
 * would fire at once. An out-of-range value is recorded, so the start-up
 * `assertEnvValid` refuses the boot naming it.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const TIMERS = [
  'COMPLIANCE_REGEX_TIMEOUT_MS',
  'COMPLIANCE_SCAN_STALE_TIMEOUT_MS',
  'SCAN_SCHEDULER_INTERVAL_MS',
  'SCAN_LOCK_TTL_MS',
  'DIGEST_SCHEDULER_INTERVAL_MS',
  'DIGEST_LOCK_TTL_MS',
  'COMPLIANCE_AUDIT_PRUNE_INTERVAL_MS',
  'COMPLIANCE_AUDIT_PRUNE_STARTUP_DELAY_MS',
  'COMPLIANCE_AUDIT_PRUNE_LOCK_TTL_MS',
  'COMPLIANCE_EXEMPTION_EXPIRY_INTERVAL_MS',
  'COMPLIANCE_EXEMPTION_EXPIRY_STARTUP_DELAY_MS',
  'COMPLIANCE_EXEMPTION_EXPIRY_LOCK_TTL_MS',
  'COMPLIANCE_NOTIFY_TIMEOUT_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryComplianceSetting } = await import('../src/read-every-setting.js');
    readEveryComplianceSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
