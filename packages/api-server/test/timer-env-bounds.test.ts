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
  'QUOTA_CHECK_CACHE_TTL_MS',
  'QUOTA_CHECK_DENIED_CACHE_MS',
  'READINESS_MONITOR_INTERVAL_MS',
  'READINESS_RETRY_BASE_MS',
  'READINESS_RETRY_MAX_MS',
  'SHUTDOWN_TIMEOUT_MS',
  'REQUEST_TIMEOUT_MS',
  'SSE_CLIENT_TIMEOUT_MS',
  'SSE_CLEANUP_INTERVAL_MS',
  'SSE_SUBSCRIBE_RETRY_MIN_MS',
  'SSE_SUBSCRIBE_RETRY_MAX_MS',
  'SSE_STREAM_OWNER_TTL_MS',
  'HEALTH_POSTGRES_TIMEOUT_MS',
  'HEALTH_REDIS_TIMEOUT_MS',
  'MONGO_SERVER_SELECTION_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryApiServerSetting } = await import('../src/config.js');
    readEveryApiServerSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
