// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryApiCoreSetting` reads every lazily read api-core knob (the
 * `apiCoreConfig` leaves and the per-call accessors), so a bad value of one is
 * recorded before a service's start-up `assertEnvValid` and refuses the boot,
 * instead of only warning on first use after the service is listening.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const BAD: Array<[string, string]> = [
  ['EVENT_BUS_BATCH_SIZE', 'lots'], // an apiCoreConfig leaf, read on first use
  ['PLUGIN_VULN_GATE_KEV', 'maybe'], // read per scan
  ['PLUGIN_SCAN_STALE_HOURS', '0'], // read per listing
  ['SSE_MAX_TICKETS_PER_ORG', 'ten'], // read per ticket store
  ['ONCALL_DEADMAN_INTERVAL_MS', '10'], // read when the dead-man timer starts
  ['JWKS_FETCH_TIMEOUT_MS', '3s'], // read per JWKS fetch
  ['API_KEY_EXCHANGE_TIMEOUT_MS', '0'], // read per key exchange
  ['PLATFORM_SERVICE_PORT', 'http'], // read per internal client
  ['QUOTA_SERVICE_PORT', '70000'], // a port outside 1-65535
  ['SUPPORT_BUSINESS_HOURS_END_HOUR', '25'], // read per SLA computation
  // Past Node's 2^31-1 ms timer ceiling a delay fires after 1 ms: every fetch
  // would time out at once, and the dead-man switch would beat in a hot loop.
  ['JWKS_FETCH_TIMEOUT_MS', '3000000000'],
  ['API_KEY_EXCHANGE_TIMEOUT_MS', '3000000000'],
  ['ONCALL_EVENTS_TIMEOUT_MS', '3000000000'],
  ['ONCALL_DEADMAN_INTERVAL_MS', '3000000000'],
  // A typo'd provider must not silently resolve to PagerDuty's endpoint with
  // this deployment's routing key.
  ['ONCALL_PROVIDER', 'custon'],
];

afterEach(() => {
  for (const [name] of BAD) delete process.env[name];
});

describe('readEveryApiCoreSetting', () => {
  it('reads cleanly with nothing set', async () => {
    jest.resetModules();
    const { readEveryApiCoreSetting } = await import('../src/read-every-setting.js');
    const { assertEnvValid } = await import('../src/utils/env.js');
    readEveryApiCoreSetting();
    expect(() => assertEnvValid()).not.toThrow();
  });

  it.each(BAD)('records %s=%s, so assertEnvValid refuses the boot naming it', async (name, value) => {
    process.env[name] = value;
    jest.resetModules();
    const { readEveryApiCoreSetting } = await import('../src/read-every-setting.js');
    const { assertEnvValid, envProblems } = await import('../src/utils/env.js');
    expect(envProblems().has(name)).toBe(false);
    readEveryApiCoreSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value}"`));
  });
});
