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

import { aiCoreConfig, PLATFORM_MODEL_SCHEDULE_PREFIX } from './config.js';
import { evaluateSchedule, scheduleWindow, type ScheduleWindow, type ScheduleWindowSettings } from './schedule-window.js';

/** Where the Platform model stands right now: `disabled` (`PLATFORM_MODEL_ENABLED` is not true), else its schedule's state. */
export type PlatformModelWindowState = 'disabled' | ScheduleWindow['state'];

/**
 * The window as clients see it (`GET …/providers` → `window`, and
 * `platformDefault().window`). `message` is also set for `disabled`: the
 * platform has no model of its own.
 */
export interface PlatformModelWindow extends Omit<ScheduleWindow, 'state'> {
  state: PlatformModelWindowState;
}

/** The sentence for a platform with no model of its own: a request must name a provider and key. */
export const PLATFORM_MODEL_DISABLED_MESSAGE = 'This platform has no model of its own — choose an AI provider and key.';

/** The Platform model's schedule settings, or null while the model is disabled. */
export function platformModelScheduleSettings(): ScheduleWindowSettings | null {
  const pm = aiCoreConfig.platformModel;
  if (!pm.enabled) return null;
  return { subject: 'The platform model', prefix: PLATFORM_MODEL_SCHEDULE_PREFIX, ...pm.schedule };
}

/** Where the Platform model's window stands at `now` (see {@link PlatformModelWindow}). */
export function platformModelWindow(now: Date = new Date()): PlatformModelWindow {
  const settings = platformModelScheduleSettings();
  if (!settings) return { state: 'disabled', message: PLATFORM_MODEL_DISABLED_MESSAGE, resumesAt: null, closesAt: null };
  return scheduleWindow(settings, now);
}

/** The scheduled-off answer at `now`, or null when the model is not scheduled off. */
export function platformModelScheduledOff(now: Date = new Date()): { sentence: string; providerRequired: string; resumesAt: string } | null {
  const settings = platformModelScheduleSettings();
  const e = settings ? evaluateSchedule(settings, now) : null;
  if (e?.kind !== 'closed') return null;
  return {
    sentence: e.sentence,
    providerRequired: `The platform model is off right now (back ${e.back} ${e.zone}) — choose an AI provider and key.`,
    resumesAt: e.resumesAt.toISOString(),
  };
}
