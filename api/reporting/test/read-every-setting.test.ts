// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryReportingSetting` (index.ts, at boot) reads every knob the service uses, so a bad
 * value of one read only later is recorded before `runServer`'s
 * `assertEnvValid` and refuses the boot instead of warning on first use.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const BAD: Array<[string, string]> = [
  ['REPORT_SCHEDULER_BATCH', 'lots'], // own getter, read when the report scheduler is built
  ['REPORT_PDF_TIMEOUT_MS', '20s'], // own getter, read per PDF render
  ['REPORTING_ROLLUP_BATCH_DAYS', '0'], // pipeline-data, read per rollup pass
  ['OPENAI_COMPATIBLE_CONTEXT_TOKENS', '32k'], // ai-core, read per AI summary
];

afterEach(() => { for (const [name] of BAD) delete process.env[name]; });

describe('readEveryReportingSetting', () => {
  it('reads cleanly with nothing set', async () => {
    jest.resetModules();
    const { readEveryReportingSetting } = await import('../src/read-every-setting.js');
    const { envProblems } = await import('@pipeline-builder/api-core');
    readEveryReportingSetting();
    expect([...envProblems().keys()]).toEqual([]);
  });

  it.each(BAD)('records %s=%s, so assertEnvValid refuses the boot', async (name, value) => {
    jest.resetModules();
    process.env[name] = value;
    const { readEveryReportingSetting } = await import('../src/read-every-setting.js');
    const { assertEnvValid, envProblems } = await import('@pipeline-builder/api-core');
    expect(envProblems().has(name)).toBe(false);
    readEveryReportingSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value}"`));
  });
});
