// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryOpsCenterSetting` (index.ts, at boot) reads every knob the service uses, so a bad
 * value of one read only later is recorded before `runServer`'s
 * `assertEnvValid` and refuses the boot instead of warning on first use.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const BAD: Array<[string, string]> = [
  ['SOFT_DELETE_PURGE_INTERVAL_HOURS', '0'], // pipeline-data, read when the purge scheduler is built
  ['MANAGED_TOOLCHAIN_PARENT_CACHE_MAX', 'many'], // pipeline-data, read per parent-org lookup
];

afterEach(() => { for (const [name] of BAD) delete process.env[name]; });

describe('readEveryOpsCenterSetting', () => {
  it('reads cleanly with nothing set', async () => {
    jest.resetModules();
    const { readEveryOpsCenterSetting } = await import('../src/read-every-setting.js');
    const { envProblems } = await import('@pipeline-builder/api-core');
    readEveryOpsCenterSetting();
    expect([...envProblems().keys()]).toEqual([]);
  });

  it.each(BAD)('records %s=%s, so assertEnvValid refuses the boot', async (name, value) => {
    jest.resetModules();
    process.env[name] = value;
    const { readEveryOpsCenterSetting } = await import('../src/read-every-setting.js');
    const { assertEnvValid, envProblems } = await import('@pipeline-builder/api-core');
    expect(envProblems().has(name)).toBe(false);
    readEveryOpsCenterSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value}"`));
  });
});
