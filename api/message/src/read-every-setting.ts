// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readEveryAiCoreSetting, warnOnMisconfiguredAiDefault } from '@pipeline-builder/ai-core';
import { readConfigTree } from '@pipeline-builder/api-core';
import { s3ForcePathStyle } from '@pipeline-builder/api-core/s3';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { config } from './config.js';

/**
 * Read every setting the message service uses once, now: its own config (the
 * pending-attachment TTL is a getter read per sweep) and the shared packages'
 * lazily read knobs (pipeline-data's per-call getters, ai-core's per-call
 * provider settings, the S3 client's path-style switch, read when the client is
 * first built). Without this a bad value of such a knob was recorded only after
 * `runServer`'s `assertEnvValid`: a warning and the default. Called by
 * `index.ts` before anything is built, so every bad value refuses the boot.
 * (api-core's and api-server's own knobs are read by `startServer` itself.)
 *
 * Its own module, imported only by `index.ts`, so the many suites that stub a
 * shared package and import the real `config.ts` never meet these imports.
 */
export function readEveryMessageSetting(): void {
  readConfigTree(config);
  readEveryPipelineDataSetting();
  readEveryAiCoreSetting();
  // A configured AI default that cannot serve (AI_DEFAULT_PROVIDER not available here,
  // AI_DEFAULT_MODEL not offered by it) is logged now, not on the first AI request.
  warnOnMisconfiguredAiDefault();
  s3ForcePathStyle();
}
