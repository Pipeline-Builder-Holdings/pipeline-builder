// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readConfigTree } from '@pipeline-builder/api-core';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { config } from './config.js';

/**
 * Read every setting the compliance service uses once, now: its own config (read at import; read again here so the set is complete), and pipeline-data's per-call getters.
 * Without this a bad value of a knob read only later was recorded after
 * `runServer`'s `assertEnvValid`: a warning and the default. Called by
 * `index.ts` before anything is built, so every bad value refuses the boot.
 * (api-core's and api-server's own knobs are read by `startServer` itself.)
 *
 * Its own module, imported only by `index.ts`, so the suites that stub a shared
 * package and import the real config never meet these imports.
 */
export function readEveryComplianceSetting(): void {
  readConfigTree(config);
  readEveryPipelineDataSetting();
}
