// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's own schedule window (`ASK_AGENT_SCHEDULE_*`), separate from the Platform model's:
 * outside it ask-agent offers help topics only, whatever the provider or key. Unset
 * or `ASK_AGENT_SCHEDULE_ENABLED=false` is always on. Evaluated by the shared
 * schedule-window code, so its rule and its sentence match the Platform model's.
 */

import { recordEnvProblem } from '@pipeline-builder/api-core';
import { askScheduleConfig } from './config.js';
import { parseSchedule, scheduleWindow, type ScheduleWindow, type ScheduleWindowSettings } from './schedule-window.js';

/** The prefix of Ask's schedule settings (`ASK_AGENT_SCHEDULE_UP`, …). */
const ASK_SCHEDULE_PREFIX = 'ASK_AGENT_SCHEDULE';

function settings(): ScheduleWindowSettings {
  return { subject: 'Ask', prefix: ASK_SCHEDULE_PREFIX, ...askScheduleConfig };
}

/** Where Ask's window stands at `now`: `always-on`, `open` (with `closesAt`) or `closed` (with its sentence and `resumesAt`). */
export function askWindow(now: Date = new Date()): ScheduleWindow {
  return scheduleWindow(settings(), now);
}

/**
 * Record every `ASK_AGENT_SCHEDULE_*` problem as an env problem, for ask-agent's start-up
 * (before its `assertEnvValid`): a malformed ENABLED or TIMEZONE, and — with the
 * schedule on — any UP/DOWN that breaks the cron-shape rule. TIMEZONE/UP/DOWN are
 * not read while the schedule is off.
 */
export function recordAskScheduleProblems(): void {
  const c = askScheduleConfig;
  if (!c.enabled) return;
  void c.timeZone;
  const parsed = parseSchedule(c.up, c.down, ASK_SCHEDULE_PREFIX);
  if (!parsed.ok) recordEnvProblem(parsed.setting, parsed.problem);
}
