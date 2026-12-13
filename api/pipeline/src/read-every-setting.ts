// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readEveryAiCoreSetting, warnOnMisconfiguredAiDefault } from '@pipeline-builder/ai-core';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { readEveryConfigValue } from './config.js';
import { readEveryRunnerSetting } from './runners/vocabulary.js';

/**
 * Read every setting the pipeline service uses once, now: its own config, the
 * runner settings and tunables, and the pipeline-data and ai-core knobs. Most
 * are read per call, so without this a bad value would be recorded only after
 * runServer's `assertEnvValid` (a warning and the fallback). index.ts calls it
 * before runServer, so each refuses the boot naming its variable. (api-core's
 * and api-server's own knobs are read by startServer itself.)
 */
export function readEveryPipelineSetting(): void {
  readEveryConfigValue();
  readEveryRunnerSetting();
  readEveryPipelineDataSetting();
  readEveryAiCoreSetting();
  // A configured AI default that cannot serve (AI_DEFAULT_PROVIDER not available here,
  // AI_DEFAULT_MODEL not offered by it) is logged now, not on the first AI request.
  warnOnMisconfiguredAiDefault();
}
