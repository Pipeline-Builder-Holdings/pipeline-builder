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
import { platformModelScheduleSettings } from './platform-model-window.js';
import { backPhrase, evaluateSchedule, parseSchedule, scheduleWindow, type ScheduleWindow, type ScheduleWindowSettings } from './schedule-window.js';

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

/**
 * Where Ask can actually ANSWER: its own window joined with the Platform
 * model's, the only model it answers with (see {@link askAnswerWindow}).
 */
export type AskAnswerWindow =
  /** `PLATFORM_MODEL_ENABLED` is not true: a deployment setting, so it outranks either window. */
  | { state: 'platform-model-disabled' }
  /** Both open (or always on). `closesAt`: the EARLIER of their closes, null when neither closes. */
  | { state: 'open'; closesAt: string | null }
  /**
   * One is closed: `closed` names it (Ask's own is named first). `resumesAt` is
   * the first instant BOTH are open, null when they do not overlap within
   * {@link JOINT_SEARCH_MS}; `message` is the closed window's sentence, naming
   * that instant.
   */
  | { state: 'closed'; closed: 'ask' | 'platform-model'; message: string; resumesAt: string | null };

/** How far ahead a joint opening is searched for: a weekly schedule repeats within it. */
const JOINT_SEARCH_MS = 8 * 86_400_000;

/**
 * Ask's window AND the Platform model's at `now`. The two are separate
 * schedules, possibly in different zones, so neither one's own edges are Ask's:
 * the Platform model closing ends Ask's answers as surely as Ask's own window
 * does, and a window reopening while the other is still shut brings nothing back.
 *
 * The joint reopening steps over the two schedules' next UP firings: from each
 * candidate, whichever window is still closed moves it to that window's
 * `resumesAt`, until both are open (or {@link JOINT_SEARCH_MS} has passed).
 */
export function askAnswerWindow(now: Date = new Date()): AskAnswerWindow {
  const pm = platformModelScheduleSettings();
  if (!pm) return { state: 'platform-model-disabled' };
  const ask = settings();
  const a = evaluateSchedule(ask, now);
  const p = evaluateSchedule(pm, now);
  if (a.kind !== 'closed' && p.kind !== 'closed') {
    const closes = [a, p].flatMap((e) => (e.kind === 'open' ? [e.closesAt.getTime()] : []));
    return { state: 'open', closesAt: closes.length ? new Date(Math.min(...closes)).toISOString() : null };
  }
  const [closedSettings, closed, which] = a.kind === 'closed' ? [ask, a, 'ask' as const] : [pm, p as Extract<typeof p, { kind: 'closed' }>, 'platform-model' as const];

  // The first instant at or after `now` when both are open.
  const limit = now.getTime() + JOINT_SEARCH_MS;
  let at = now;
  let reopenedBy: ScheduleWindowSettings | undefined;
  let joint: Date | null = null;
  while (at.getTime() <= limit) {
    const step = [ask, pm].map((s) => [s, evaluateSchedule(s, at)] as const).find(([, e]) => e.kind === 'closed');
    if (!step) { joint = at; break; }
    const [s, e] = step;
    if (e.kind !== 'closed') break;
    at = e.resumesAt;
    reopenedBy = s;
  }
  const subject = `${closedSettings.subject} runs ${closed.when} and is off right now`;
  if (!joint || !reopenedBy) {
    const other = which === 'ask' ? 'the platform model\'s' : 'Ask\'s';
    return { state: 'closed', closed: which, message: `${subject}, and its window does not overlap ${other} in the coming week`, resumesAt: null };
  }
  // Its own return when that IS the joint one: the sentence its schedule says.
  const message = joint.getTime() === closed.resumesAt.getTime() ? closed.sentence : `${subject}; back ${backPhrase(reopenedBy, joint, now)}`;
  return { state: 'closed', closed: which, message, resumesAt: joint.toISOString() };
}
