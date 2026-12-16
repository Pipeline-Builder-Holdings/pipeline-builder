// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryPipelineSetting` (index.ts, before runServer) reads the service's
 * own knobs AND the shared ones it uses — the runner tunables, pipeline-data's
 * and ai-core's — so a bad value of any refuses the boot instead of warning on
 * first use.
 */

import { afterEach, describe, expect, it } from '@jest/globals';
import { assertEnvValid, envProblems, resetEnvProblems } from '@pipeline-builder/api-core';

const { readEveryPipelineSetting } = await import('../src/read-every-setting.js');

const BAD: Array<[string, string]> = [
  ['PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS', 'six'], // the service's own config
  ['RUNNER_DEPLOY_STATUS_POLL_SECONDS', '30.5'], // a runner tunable
  ['RUNNER_REQUEST_RETENTION_DAYS', '7.9'], // a runner setting
  ['SOFT_DELETE_PURGE_INTERVAL_HOURS', 'six'], // pipeline-data
  ['PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'Mars/Olympus'], // ai-core
];

afterEach(() => { for (const [name] of BAD) delete process.env[name]; resetEnvProblems(); });

describe('readEveryPipelineSetting', () => {
  it('reads cleanly with nothing set', () => {
    resetEnvProblems();
    readEveryPipelineSetting();
    expect([...envProblems().keys()]).toEqual([]);
  });

  it.each(BAD)('records %s=%s, so the boot is refused', (name, value) => {
    resetEnvProblems();
    process.env[name] = value;
    readEveryPipelineSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value.replace('.', '\\.')}"`));
  });
});
