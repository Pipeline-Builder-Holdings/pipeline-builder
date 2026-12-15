// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readEveryAiCoreSetting, recordAskScheduleProblems } from '@pipeline-builder/ai-core';
import { readConfigTree } from '@pipeline-builder/api-core';

import { config } from './config.js';

/**
 * Read every ask-agent setting once, now (its own getters, ai-core's, which
 * switches the Platform model gating on, and Ask's own schedule, which only
 * ask-agent reads), so a bad value of a knob read per call
 * (`PLATFORM_MODEL_SCHEDULE_ENABLED`, `ASK_AGENT_SCHEDULE_*`) is recorded before
 * runServer's `assertEnvValid` and refuses the boot instead of warning later.
 * (api-core's and api-server's own knobs are read by startServer itself.)
 */
export function readEveryAskAgentSetting(): void {
  readConfigTree(config);
  readEveryAiCoreSetting();
  // Ask's own schedule: a malformed ASK_AGENT_SCHEDULE_* is recorded as an env problem.
  recordAskScheduleProblems();
}
