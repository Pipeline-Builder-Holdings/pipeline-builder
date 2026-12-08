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
  'TOOLCHAIN_FIX_RESUME_INTERVAL_MS',
  'PLUGIN_CRANE_TIMEOUT_MS',
  'PLUGIN_ORG_SLOT_DELAY_MS',
  'PLUGIN_ORG_SLOT_MAX_DELAY_MS',
  'PLUGIN_ORG_SLOT_MAX_WAIT_MS',
  'PLUGIN_ORG_SLOT_SCRUB_MS',
  'PLUGIN_DLQ_SCAN_INTERVAL_MS',
  'PLUGIN_QUEUE_METRICS_INTERVAL_MS',
  'PLUGIN_TIER_CACHE_TTL_MS',
  'PLUGIN_TRIAGE_CACHE_TTL_MS',
  'PLUGIN_RESCAN_LOCK_TTL_MS',
  'PLUGIN_VULN_SCAN_TIMEOUT_MS',
  'PLUGIN_GRYPE_DB_UPDATE_TIMEOUT_MS',
  'PLUGIN_GRYPE_DB_UPDATE_INTERVAL_MS',
  'PLUGIN_GRYPE_DB_STATUS_TIMEOUT_MS',
  'PLUGIN_UPLOAD_TIMEOUT_MS',
  'PLUGIN_STORAGE_RECLAIM_TIMEOUT_MS',
  'ECOSYSTEM_NOTIFY_INTERVAL_MS',
  'ECOSYSTEM_STATS_INTERVAL_MS',
  'ECOSYSTEM_MAINTENANCE_INTERVAL_MS',
  'ECOSYSTEM_EXECUTION_INTERVAL_MS',
  'ECOSYSTEM_METRICS_INTERVAL_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryPluginServiceSetting } = await import('../src/read-every-setting.js');
    readEveryPluginServiceSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
