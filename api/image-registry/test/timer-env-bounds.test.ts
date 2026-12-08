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
  'REGISTRY_HTTP_TIMEOUT_MS',
  'REGISTRY_BLOB_STREAM_TIMEOUT_MS',
  'REGISTRY_CLIENT_CACHE_TTL_MS',
  'HTTP_CLIENT_TIMEOUT_MS',
  'REGISTRY_TOKEN_RATE_LIMIT_WINDOW_MS',
  'REGISTRY_STORAGE_CACHE_TTL_MS',
  'REGISTRY_STORAGE_BREAKDOWN_MAX_STALE_MS',
  'REGISTRY_PUBLICATION_CACHE_TTL_MS',
  'PUBLIC_VERIFY_CACHE_TTL_MS',
  'REGISTRY_PUBLICATION_LOCK_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS',
  'REGISTRY_GC_STARTUP_DELAY_MS',
  'REGISTRY_GC_LOCK_TTL_MS',
  'REGISTRY_QUARANTINE_GC_STARTUP_DELAY_MS',
  'REGISTRY_QUARANTINE_GC_LOCK_TTL_MS',
  'REGISTRY_STORAGE_SNAPSHOT_INTERVAL_MS',
  'REGISTRY_STORAGE_SNAPSHOT_STARTUP_DELAY_MS',
  'REGISTRY_STORAGE_SNAPSHOT_LOCK_TTL_MS',
  'PLUGIN_SIGNING_TIMEOUT_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    process.env.IMAGE_REGISTRY_HOST ||= 'registry';
    process.env.REGISTRY_TOKEN_PRIVATE_KEY ||= 'key';
    process.env.REGISTRY_TOKEN_CERTIFICATE ||= 'cert';
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    await import('../src/config/index.js');
    const { readEveryRegistrySetting } = await import('../src/config/tunables.js');
    readEveryRegistrySetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
