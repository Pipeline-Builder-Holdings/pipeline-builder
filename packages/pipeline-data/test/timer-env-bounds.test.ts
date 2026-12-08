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
  'DRIZZLE_IDLE_TIMEOUT_MS',
  'DRIZZLE_CONNECTION_TIMEOUT_MS',
  'DB_RETRY_DELAY_MS',
  'DB_CLOSE_TIMEOUT_MS',
  'SOFT_DELETE_PURGE_STARTUP_DELAY_MS',
  'SOFT_DELETE_PURGE_LOCK_TTL_MS',
  'DB_READ_LAG_SAMPLE_MS',
  'DB_READ_LAG_SAMPLE_TIMEOUT_MS',
  'PUBLIC_DIRECTORY_IDLE_TIMEOUT_MS',
  'PUBLIC_DIRECTORY_QUERY_TIMEOUT_MS',
  'MANAGED_TOOLCHAIN_PARENT_CACHE_TTL_MS',
  'MANAGED_TOOLCHAIN_PARENT_TIMEOUT_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryPipelineDataSetting } = await import('../src/read-every-setting.js');
    readEveryPipelineDataSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });

  it('refuses DB_STATEMENT_TIMEOUT_MS past 2147483647 ms (a strict knob: the read throws)', async () => {
    jest.resetModules();
    process.env.DB_STATEMENT_TIMEOUT_MS = '2147483648';
    try {
      const { readEveryPipelineDataSetting } = await import('../src/read-every-setting.js');
      expect(() => readEveryPipelineDataSetting()).toThrow(/DB_STATEMENT_TIMEOUT_MS="2147483648" is outside the allowed range 0\.\.2147483647/);
    } finally {
      delete process.env.DB_STATEMENT_TIMEOUT_MS;
    }
  });
});
