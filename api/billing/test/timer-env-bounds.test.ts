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
  'OFFERS_PROFILE_INTERVAL_MS',
  'OFFERS_CYCLE_INTERVAL_MS',
  'BILLING_LIFECYCLE_CHECK_INTERVAL_MS',
  'BILLING_ENTITLEMENT_DRIFT_INTERVAL_MS',
  'BILLING_METERING_INTERVAL_MS',
  'BILLING_PROMOTION_BACKFILL_INTERVAL_MS',
  'BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS',
  'BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryBillingSetting } = await import('../src/read-every-setting.js');
    readEveryBillingSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
