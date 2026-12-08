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
  'S2S_BREAKER_COOLDOWN_MS',
  'EVENT_BUS_BLOCK_MS',
  'EVENT_BUS_MIN_IDLE_MS',
  'EVENT_BUS_LAG_CHECK_INTERVAL_MS',
  'AUDIT_SPOOL_STALE_OWNER_MS',
  'API_KEY_EXCHANGE_NEGATIVE_TTL_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('../src/utils/env.js');
    resetEnvProblems();
    const { readEveryApiCoreSetting } = await import('../src/read-every-setting.js');
    readEveryApiCoreSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
