// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readConfigTree } from '@pipeline-builder/api-core';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { config } from './config/index.js';

/**
 * Read every setting the ops-center service uses once, now: its own config (its getters are plain strings; read here so the set is complete), and pipeline-data's per-call getters.
 * Without this a bad value of a knob read only later was recorded after
 * `runServer`'s `assertEnvValid`: a warning and the default. Called by
 * `index.ts` before anything is built, so every bad value refuses the boot.
 * (api-core's and api-server's own knobs are read by `startServer` itself.)
 *
 * Its own module, imported only by `index.ts`, so the suites that stub a shared
 * package and import the real config never meet these imports.
 */
export function readEveryOpsCenterSetting(): void {
  readConfigTree(config);
  readEveryPipelineDataSetting();
}
