// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Platform model's schedule window, so pipeline, plugin and ask-agent read
 * ONE window: the server enforces it in `resolveModelSelection` (before any
 * reservation), and every `GET …/providers` reports it.
 *
 * The window is `PLATFORM_MODEL_SCHEDULE_UP` / `_DOWN` read in
 * `PLATFORM_MODEL_SCHEDULE_TIMEZONE`, evaluated by the shared schedule-window
 * code (`schedule-window.ts`, which Ask's schedule uses too). It applies to the
 * Platform model only: a BYOK key is never affected.
 */

import { aiCoreConfig } from './config.js';
import { evaluateSchedule, parseSchedule, type EvaluatedSchedule, type Schedule, type ScheduleParse } from './schedule-window.js';

/** Where the Platform model stands right now. */
export type PlatformModelWindowState =
  /** `PLATFORM_MODEL_ENABLED` is not true: the platform has no model of its own. */
  | 'disabled'
  /** Enabled with no schedule: available at all times. */
  | 'always-on'
  /** Inside its window: available until `closesAt`. */
  | 'open'
  /** Outside its window: back at `resumesAt`. */
  | 'closed';

/** The window as clients see it (`GET …/providers` → `window`, and `platformDefault().window`). */
export interface PlatformModelWindow {
  state: PlatformModelWindowState;
  /** A sentence for the user when the model cannot serve (`disabled`, `closed`); null otherwise. */
  message: string | null;
  /** `closed`: the instant it opens again (ISO 8601, UTC). Null otherwise. */
  resumesAt: string | null;
  /** `open`: the instant it closes (ISO 8601, UTC). Null otherwise. */
  closesAt: string | null;
}

/** The sentence for a platform with no model of its own: a request must name a provider and key. */
export const PLATFORM_MODEL_DISABLED_MESSAGE = 'This platform has no model of its own — choose an AI provider and key.';

/** A Platform model schedule that obeys the cron-shape rule. */
export type PlatformModelSchedule = Schedule;

export type PlatformModelScheduleParse = ScheduleParse<'PLATFORM_MODEL_SCHEDULE'>;

/** The Platform model's schedule under the cron-shape rule (see {@link parseSchedule}). */
export function parsePlatformModelSchedule(up: string, down: string): PlatformModelScheduleParse {
  return parseSchedule(up, down, 'PLATFORM_MODEL_SCHEDULE');
}

function evaluate(now: Date): EvaluatedSchedule | { kind: 'disabled' } {
  const pm = aiCoreConfig.platformModel;
  if (!pm.enabled) return { kind: 'disabled' };
  return evaluateSchedule({ subject: 'The platform model', prefix: 'PLATFORM_MODEL_SCHEDULE', ...pm.schedule }, now);
}

/** Where the Platform model's window stands at `now` (see {@link PlatformModelWindow}). */
export function platformModelWindow(now: Date = new Date()): PlatformModelWindow {
  const e = evaluate(now);
  switch (e.kind) {
    case 'disabled': return { state: 'disabled', message: PLATFORM_MODEL_DISABLED_MESSAGE, resumesAt: null, closesAt: null };
    case 'always-on': return { state: 'always-on', message: null, resumesAt: null, closesAt: null };
    case 'open': return { state: 'open', message: null, resumesAt: null, closesAt: e.closesAt.toISOString() };
    case 'closed': return { state: 'closed', message: e.sentence, resumesAt: e.resumesAt.toISOString(), closesAt: null };
  }
}

/** The scheduled-off answer at `now`, or null when the model is not scheduled off. */
export function platformModelScheduledOff(now: Date = new Date()): { sentence: string; providerRequired: string; resumesAt: string } | null {
  const e = evaluate(now);
  if (e.kind !== 'closed') return null;
  return {
    sentence: e.sentence,
    providerRequired: `The platform model is off right now (back ${e.back} ${e.zone}) — choose an AI provider and key.`,
    resumesAt: e.resumesAt.toISOString(),
  };
}
