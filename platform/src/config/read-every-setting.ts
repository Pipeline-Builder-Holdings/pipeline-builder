// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readConfigTree, readEveryApiCoreSetting } from '@pipeline-builder/api-core';
import { readEveryApiServerSetting } from '@pipeline-builder/api-server';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { envLite } from './env-lite.js';

/**
 * Read every setting platform reads lazily, now. `config` is read at import,
 * but `envLite` and the shared packages' knobs (api-core, api-server,
 * pipeline-data) are read on access — per request, per sweep — so a bad value
 * of one would be recorded only after the boot's `assertEnvValid` (a warning
 * and the fallback). `startServer` calls this right before that check, so every
 * malformed or out-of-range value refuses the boot naming its variable.
 */
export function readEveryPlatformSetting(): void {
  readConfigTree(envLite);
  readEveryApiCoreSetting();
  readEveryApiServerSetting();
  readEveryPipelineDataSetting();
}
