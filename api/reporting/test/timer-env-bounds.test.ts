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
  'REPORTING_HTTP_TIMEOUT_MS',
  'REPORTING_RETENTION_STARTUP_DELAY_MS',
  'REPORTING_RETENTION_LOCK_TTL_MS',
  'REPORTING_ROLLUP_STARTUP_DELAY_MS',
  'REPORTING_ROLLUP_LOCK_TTL_MS',
  'REPORT_SCHEDULER_INTERVAL_MS',
  'REPORT_SCHEDULER_STARTUP_DELAY_MS',
  'REPORT_SCHEDULER_LOCK_TTL_MS',
  'REPORT_RUN_TIMEOUT_MS',
  'REPORT_JITTER_MS',
  'REPORT_DELIVERY_TIMEOUT_MS',
  'REPORT_DELIVERY_STALE_MS',
  'REPORT_EMAIL_STATUS_CACHE_MS',
  'REPORT_PDF_TIMEOUT_MS',
  'REPORT_PDF_QUEUE_WAIT_MS',
  'REPORT_PDF_AVAILABILITY_CACHE_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryReportingSetting } = await import('../src/read-every-setting.js');
    readEveryReportingSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
