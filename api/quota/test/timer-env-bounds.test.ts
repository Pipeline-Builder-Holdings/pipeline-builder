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
  'QUOTA_AT_RISK_CACHE_TTL_MS',
  'QUOTA_POOL_FALLBACK_TTL_MS',
  'QUOTA_STORAGE_USAGE_CACHE_TTL_MS',
  'QUOTA_STORAGE_SWEEP_STARTUP_DELAY_MS',
  'QUOTA_STORAGE_SWEEP_LOCK_TTL_MS',
  'QUOTA_AI_CONTROLS_CACHE_TTL_MS',
  'QUOTA_NOTICE_SETTINGS_CACHE_TTL_MS',
  'QUOTA_STORAGE_USAGE_TIMEOUT_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryQuotaSetting } = await import('../src/config.js');
    readEveryQuotaSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
