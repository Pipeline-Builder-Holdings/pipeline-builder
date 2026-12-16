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
  'LIMITER_WINDOW_MS',
  'OBSERVABILITY_LIMITER_WINDOW_MS',
  'ALERT_WEBHOOK_LIMITER_WINDOW_MS',
  'CLIENT_VITALS_LIMITER_WINDOW_MS',
  'PVC_AUTOEXPAND_DRIFT_INTERVAL_MS',
  'ALERTMANAGER_TIMEOUT_MS',
  'PROMETHEUS_QUERY_TIMEOUT_MS',
  'LOKI_QUERY_TIMEOUT_MS',
  'LOG_EXPORT_DEADLINE_MS',
  'ALERT_DELIVERY_TIMEOUT_MS',
  'ALERT_DELIVERY_DEDUPE_TTL_MS',
  'ALERT_EMAIL_STATUS_TTL_MS',
  'ALERT_DELIVERY_HEALTH_WINDOW_MS',
  'ALERT_DELIVERY_HEALTH_INTERVAL_MS',
  'ALERT_DELIVERY_STATUS_RETENTION_INTERVAL_MS',
  'ONCALL_ROTA_INTERVAL_MS',
  'K8S_REQUEST_TIMEOUT_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    jest.resetModules();
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryOpsCenterSetting } = await import('../src/read-every-setting.js');
    readEveryOpsCenterSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
