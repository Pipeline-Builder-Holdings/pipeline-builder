// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readEveryAiCoreSetting, warnOnMisconfiguredAiDefault } from '@pipeline-builder/ai-core';
import { readConfigTree } from '@pipeline-builder/api-core';

import { config } from './config.js';

/**
 * Read every ask-agent setting once, now (its own getters and ai-core's), so a
 * bad value of a knob read per call (`ASK_SCHEDULE_ENABLED`) is recorded before
 * runServer's `assertEnvValid` and refuses the boot instead of warning later.
 * (api-core's and api-server's own knobs are read by startServer itself.)
 */
export function readEveryAskAgentSetting(): void {
  readConfigTree(config);
  readEveryAiCoreSetting();
  // A configured AI default that cannot serve (AI_DEFAULT_PROVIDER not available here,
  // AI_DEFAULT_MODEL not offered by it) is logged now, not on the first AI request.
  warnOnMisconfiguredAiDefault();
}
