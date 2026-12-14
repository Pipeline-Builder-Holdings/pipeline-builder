// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readEveryAiCoreSetting, warnOnMisconfiguredAiDefault } from '@pipeline-builder/ai-core';
import { s3ForcePathStyle } from '@pipeline-builder/api-core/s3';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { readEveryPluginSetting } from './config.js';

/**
 * Read every setting the plugin service uses once, now: its own config
 * ({@link readEveryPluginSetting}) and the shared knobs it uses — pipeline-data's,
 * ai-core's and the S3 client's `S3_FORCE_PATH_STYLE` (read when the client is
 * first built). index.ts calls it before runServer, so a bad value of any of
 * them refuses the boot naming its variable instead of warning on first use.
 * (api-core's and api-server's own knobs are read by startServer itself.)
 */
export function readEveryPluginServiceSetting(): void {
  readEveryPluginSetting();
  readEveryPipelineDataSetting();
  readEveryAiCoreSetting();
  // A configured AI default that cannot serve (AI_DEFAULT_PROVIDER not available here,
  // AI_DEFAULT_MODEL not offered by it) is logged now, not on the first AI request.
  warnOnMisconfiguredAiDefault();
  s3ForcePathStyle();
}
