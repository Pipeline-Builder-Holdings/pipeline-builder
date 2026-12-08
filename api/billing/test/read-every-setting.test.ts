// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryBillingSetting` (index.ts, before runServer) reads every knob — the
 * per-call tunables, the lazily loaded plan catalog and pipeline-data's — so a
 * bad value of one refuses the boot instead of only warning on first use.
 */

import { jest, afterEach, describe, it, expect } from '@jest/globals';

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

describe('readEveryBillingSetting', () => {
  it('records a bad per-call tunable, a bad plan price and a bad pipeline-data knob', async () => {
    Object.assign(process.env, {
      BILLING_SUPPORT_FLOOR_FREE_SEATS: 'fifteen',
      BILLING_PLAN_PRO_MONTHLY: '29.99',
      SOFT_DELETE_PURGE_INTERVAL_HOURS: 'six',
      MONGODB_URI: 'mongodb://mongo/billing',
    });
    jest.resetModules();
    const core = await import('@pipeline-builder/api-core');
    core.resetEnvProblems();
    const { readEveryBillingSetting } = await import('../src/read-every-setting.js');
    readEveryBillingSetting();
    expect([...core.envProblems().keys()]).toEqual(expect.arrayContaining([
      'BILLING_SUPPORT_FLOOR_FREE_SEATS', 'BILLING_PLAN_PRO_MONTHLY', 'SOFT_DELETE_PURGE_INTERVAL_HOURS',
    ]));
    expect(() => core.assertEnvValid()).toThrow(/BILLING_SUPPORT_FLOOR_FREE_SEATS="fifteen"/);
    core.resetEnvProblems();
  });
});
