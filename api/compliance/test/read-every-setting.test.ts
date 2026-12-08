// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryComplianceSetting` (index.ts, at boot) reads every knob the service uses, so a bad
 * value of one read only later is recorded before `runServer`'s
 * `assertEnvValid` and refuses the boot instead of warning on first use.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const BAD: Array<[string, string]> = [
  ['SOFT_DELETE_PURGE_LOCK_TTL_MS', '5m'], // pipeline-data, read when the purge scheduler is built
  ['DB_READ_LAG_SAMPLE_MS', 'often'], // pipeline-data, read per lag sample
];

afterEach(() => { for (const [name] of BAD) delete process.env[name]; });

describe('readEveryComplianceSetting', () => {
  it('reads cleanly with nothing set', async () => {
    jest.resetModules();
    const { readEveryComplianceSetting } = await import('../src/read-every-setting.js');
    const { envProblems } = await import('@pipeline-builder/api-core');
    readEveryComplianceSetting();
    expect([...envProblems().keys()]).toEqual([]);
  });

  it.each(BAD)('records %s=%s, so assertEnvValid refuses the boot', async (name, value) => {
    jest.resetModules();
    process.env[name] = value;
    const { readEveryComplianceSetting } = await import('../src/read-every-setting.js');
    const { assertEnvValid, envProblems } = await import('@pipeline-builder/api-core');
    expect(envProblems().has(name)).toBe(false);
    readEveryComplianceSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value}"`));
  });
});
