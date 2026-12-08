// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Most of platform's `config` is read at import, but `envLite` and the shared
 * packages' knobs (api-core, api-server, pipeline-data) are read on access —
 * per request, per sweep. platform's boot reads every one of them before its
 * `assertEnvValid`, so a bad value of such a knob refuses the boot instead of
 * warning on first use after the port is open.
 * Separate file because the entrypoint can only be booted once per registry.
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import { resetEnvProblems } from '@pipeline-builder/api-core';
import { bootPlatform, waitFor, type PlatformBoot } from './helpers/platform-boot.js';

const BAD = { ORG_MAX_DOMAINS: 'lots', PLUGIN_VULN_GATE_KEV: 'maybe', SOFT_DELETE_PURGE_INTERVAL_HOURS: 'six' } as const;
let boot: PlatformBoot;

afterAll(() => {
  boot?.cleanup();
  for (const k of Object.keys(BAD)) delete process.env[k];
  resetEnvProblems();
});

describe('platform start-up reads every lazily read knob before its env check', () => {
  it('exits 1 without listening on a bad envLite / api-core / pipeline-data value', async () => {
    resetEnvProblems();
    Object.assign(process.env, BAD);
    boot = await bootPlatform();
    await waitFor(() => boot.exit.mock.calls.length > 0);
    expect(boot.exit).toHaveBeenCalledWith(1);
    expect(boot.server()).toBeUndefined();
    const { envProblems } = await import('@pipeline-builder/api-core');
    expect([...envProblems().keys()]).toEqual(expect.arrayContaining(Object.keys(BAD)));
  });
});
