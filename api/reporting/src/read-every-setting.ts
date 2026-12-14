// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readEveryAiCoreSetting, warnOnMisconfiguredAiDefault } from '@pipeline-builder/ai-core';
import { readConfigTree } from '@pipeline-builder/api-core';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { config } from './config.js';

/**
 * Read every setting the reporting service uses once, now: its own config (almost every value is a getter: read per scheduler build, per render, per delivery), and pipeline-data's per-call getters and ai-core's per-call provider settings.
 * Without this a bad value of a knob read only later was recorded after
 * `runServer`'s `assertEnvValid`: a warning and the default. Called by
 * `index.ts` before anything is built, so every bad value refuses the boot.
 * (api-core's and api-server's own knobs are read by `startServer` itself.)
 *
 * Its own module, imported only by `index.ts`, so the suites that stub a shared
 * package and import the real config never meet these imports.
 */
export function readEveryReportingSetting(): void {
  readConfigTree(config);
  readEveryPipelineDataSetting();
  readEveryAiCoreSetting();
  // A configured AI default that cannot serve (AI_DEFAULT_PROVIDER not available here,
  // AI_DEFAULT_MODEL not offered by it) is logged now, not on the first AI request.
  warnOnMisconfiguredAiDefault();
}
