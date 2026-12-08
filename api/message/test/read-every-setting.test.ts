// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryMessageSetting` (index.ts, at boot) reads every knob the service
 * uses, so a bad value of one read only later — per sweep, per call, when the
 * S3 client is first built — is recorded before `runServer`'s `assertEnvValid`
 * and refuses the boot instead of warning on first use.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const BAD: Array<[string, string]> = [
  ['MESSAGE_ATTACHMENT_PENDING_TTL_HOURS', 'a day'], // own getter, read per sweep
  ['SOFT_DELETE_PURGE_INTERVAL_HOURS', '0'], // pipeline-data, read when the purge scheduler is built
  ['BEDROCK_ENABLED', 'perhaps'], // ai-core, read per provider-registry build
  ['S3_FORCE_PATH_STYLE', 'sometimes'], // read when the S3 client is first built
];

afterEach(() => { for (const [name] of BAD) delete process.env[name]; });

describe('readEveryMessageSetting', () => {
  it('reads cleanly with nothing set', async () => {
    jest.resetModules();
    const { readEveryMessageSetting } = await import('../src/read-every-setting.js');
    const { envProblems } = await import('@pipeline-builder/api-core');
    readEveryMessageSetting();
    expect([...envProblems().keys()]).toEqual([]);
  });

  it.each(BAD)('records %s=%s, so assertEnvValid refuses the boot', async (name, value) => {
    jest.resetModules();
    process.env[name] = value;
    const { readEveryMessageSetting } = await import('../src/read-every-setting.js');
    const { assertEnvValid, envProblems } = await import('@pipeline-builder/api-core');
    expect(envProblems().has(name)).toBe(false);
    readEveryMessageSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value}"`));
  });
});
