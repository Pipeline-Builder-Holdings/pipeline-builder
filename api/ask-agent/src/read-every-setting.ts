// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { platformModelEnabled, readEveryAiCoreSetting, recordAskScheduleProblems } from '@pipeline-builder/ai-core';
import { envBoolExact, readConfigTree, recordEnvProblem } from '@pipeline-builder/api-core';

import { config } from './config.js';

/**
 * Read every ask-agent setting once, now (its own getters, ai-core's, which
 * switches the Platform model gating on, and Ask's own schedule, which only
 * ask-agent reads), so a bad value of a knob read per call
 * (`PLATFORM_MODEL_SCHEDULE_ENABLED`, `ASK_AGENT_SCHEDULE_*`) is recorded before
 * runServer's `assertEnvValid` and refuses the boot instead of warning later.
 * (api-core's and api-server's own knobs are read by startServer itself.)
 *
 * Ask answers only with the Platform model, so its schedule is refused while Ask
 * can never answer (`ASK_AGENT_ENABLED=false`, or `PLATFORM_MODEL_ENABLED` not
 * true), the same way the Platform model's own schedule is refused while the
 * model is disabled: a window that can never open is a setting that silently does nothing.
 */
export function readEveryAskAgentSetting(): void {
  readConfigTree(config);
  readEveryAiCoreSetting();
  // Ask's own schedule: a malformed ASK_AGENT_SCHEDULE_* is recorded as an env problem.
  recordAskScheduleProblems();
  if (envBoolExact('ASK_AGENT_SCHEDULE_ENABLED', false)) {
    if (!config.enabled) {
      recordEnvProblem('ASK_AGENT_SCHEDULE_ENABLED', 'ASK_AGENT_SCHEDULE_ENABLED=true while Ask is turned off (ASK_AGENT_ENABLED=false): there is no assistant to schedule');
    } else if (!platformModelEnabled()) {
      recordEnvProblem('ASK_AGENT_SCHEDULE_ENABLED', 'ASK_AGENT_SCHEDULE_ENABLED=true while the Platform model is disabled (PLATFORM_MODEL_ENABLED is not true): Ask answers only with the Platform model, so it can never answer');
    }
  }
}
