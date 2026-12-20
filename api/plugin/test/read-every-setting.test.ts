// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `readEveryPluginServiceSetting` (index.ts, before runServer) reads the shared
 * knobs the plugin service uses — pipeline-data's, ai-core's and the S3
 * client's — on top of its own, so a bad value of any refuses the boot instead
 * of warning on first use.
 */

import { afterEach, describe, expect, it } from '@jest/globals';
import { assertEnvValid, resetEnvProblems } from '@pipeline-builder/api-core';

const { readEveryPluginServiceSetting } = await import('../src/read-every-setting.js');

const BAD: Array<[string, string]> = [
  ['PLUGIN_MAX_UPLOAD_MB', '0'], // the service's own config
  ['SUBMISSION_POW_DIFFICULTY', 'hard'], // the anonymous-submission path
  ['SOFT_DELETE_PURGE_INTERVAL_HOURS', 'six'], // pipeline-data
  ['PLATFORM_MODEL_ENABLED', 'perhaps'], // ai-core
  ['S3_FORCE_PATH_STYLE', 'sometimes'], // the S3 client
];

afterEach(() => { for (const [name] of BAD) delete process.env[name]; resetEnvProblems(); });

describe('readEveryPluginServiceSetting', () => {
  it.each(BAD)('records %s=%s, so the boot is refused', (name, value) => {
    resetEnvProblems();
    process.env[name] = value;
    readEveryPluginServiceSetting();
    expect(() => assertEnvValid()).toThrow(new RegExp(`${name}="${value}"`));
  });
});
