// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Platform model's schedule window. Moved here from ask-agent's
 * `model-window.ts` so pipeline, plugin and ask-agent read ONE window: the
 * server enforces it in `resolveModelSelection` (before any reservation), every
 * `GET …/providers` reports it, and a self-hosted call that died at TCP is
 * explained by it.
 *
 * The window is `PLATFORM_MODEL_SCHEDULE_UP` / `_DOWN`, each `M H * * <dow>` with
 * the same days and DOWN later than UP (the cron-shape rule the deploy enforces
 * too), read in `PLATFORM_MODEL_SCHEDULE_TIMEZONE` — the zone the CronJobs carry
 * in `spec.timeZone`. Sentences carry the zone's CURRENT abbreviation (EST/EDT).
 * The window applies to the Platform model only: a BYOK key is never affected.
 */

import {
  OPENAI_COMPATIBLE_PROVIDER_ID, civilIn, isUsableTimeZone, nextCronRun, parseCron, timeZoneAbbreviation, weekdayOf,
  type ParsedCron,
} from '@pipeline-builder/api-core';
import { aiCoreConfig } from './config.js';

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

/** A schedule that obeys the cron-shape rule. */
export interface PlatformModelSchedule {
  /** Minutes past local midnight it opens. */
  readonly startMinute: number;
  /** Minutes past local midnight it closes (later than {@link startMinute}). */
  readonly endMinute: number;
  /** Days of week (0 = Sunday) it opens on; null = every day. */
  readonly days: ReadonlySet<number> | null;
  readonly up: ParsedCron;
  readonly down: ParsedCron;
}

export type PlatformModelScheduleParse =
  | { ok: true; schedule: PlatformModelSchedule }
  | { ok: false; setting: 'PLATFORM_MODEL_SCHEDULE_UP' | 'PLATFORM_MODEL_SCHEDULE_DOWN'; problem: string };

const PLAIN = /^\d{1,2}$/;

/** One expression's shape problem, or its parse. */
function readOne(name: 'PLATFORM_MODEL_SCHEDULE_UP' | 'PLATFORM_MODEL_SCHEDULE_DOWN', expr: string):
  { ok: true; cron: ParsedCron; minute: number } | { ok: false; setting: typeof name; problem: string } {
  const bad = (why: string) => ({ ok: false as const, setting: name, problem: `${name}="${expr}" ${why}; the schedule takes exactly "M H * * <days>" (one minute, one hour, any day-of-week list)` });
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return bad('is not a five-field cron');
  const [m, h, dom, month] = fields as [string, string, string, string, string];
  if (!PLAIN.test(m) || !PLAIN.test(h)) return bad('must fire at one minute of one hour');
  if (dom !== '*' || month !== '*') return bad('may not restrict the day of month or the month');
  const cron = parseCron(expr);
  if (!cron) return bad('is not a readable cron');
  return { ok: true, cron, minute: Number(h) * 60 + Number(m) };
}

const daysOf = (c: ParsedCron): ReadonlySet<number> | null => (c.dayOfWeek.any ? null : c.dayOfWeek.values);

function sameDays(a: ReadonlySet<number> | null, b: ReadonlySet<number> | null): boolean {
  if (a === null || b === null) return a === b;
  return a.size === b.size && [...a].every((d) => b.has(d));
}

/**
 * Read a schedule under the cron-shape rule: `M H * * <dow>` for both, the same
 * days, DOWN later than UP the same day. Anything else is a problem naming the
 * setting — exactly what this service can enforce, so the deploy refuses the same.
 */
export function parsePlatformModelSchedule(up: string, down: string): PlatformModelScheduleParse {
  const u = readOne('PLATFORM_MODEL_SCHEDULE_UP', up);
  if (!u.ok) return u;
  const d = readOne('PLATFORM_MODEL_SCHEDULE_DOWN', down);
  if (!d.ok) return d;
  if (!sameDays(daysOf(u.cron), daysOf(d.cron))) {
    return { ok: false, setting: 'PLATFORM_MODEL_SCHEDULE_DOWN', problem: 'PLATFORM_MODEL_SCHEDULE_DOWN must name the same days of week as PLATFORM_MODEL_SCHEDULE_UP' };
  }
  if (d.minute <= u.minute) {
    return { ok: false, setting: 'PLATFORM_MODEL_SCHEDULE_DOWN', problem: 'PLATFORM_MODEL_SCHEDULE_DOWN must be later in the day than PLATFORM_MODEL_SCHEDULE_UP (a window may not cross midnight)' };
  }
  return { ok: true, schedule: { startMinute: u.minute, endMinute: d.minute, days: daysOf(u.cron), up: u.cron, down: d.cron } };
}

/** `465` → `07:45`. */
function asClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The window with what its sentences need. */
type Evaluated =
  | { kind: 'disabled' }
  | { kind: 'always-on' }
  | { kind: 'open'; span: string; closesAt: Date }
  | { kind: 'closed'; when: string; back: string; zone: string; resumesAt: Date };

function evaluate(now: Date): Evaluated {
  const pm = aiCoreConfig.platformModel;
  if (!pm.enabled) return { kind: 'disabled' };
  if (pm.schedule.enabled !== true) return { kind: 'always-on' };
  const parsed = parsePlatformModelSchedule(pm.schedule.up, pm.schedule.down);
  const tz = pm.schedule.timeZone;
  // A service refuses to start with an unreadable schedule; elsewhere it is not a window.
  if (!parsed.ok || !isUsableTimeZone(tz)) return { kind: 'always-on' };
  const s = parsed.schedule;
  const c = civilIn(now, tz);
  const minute = c.hour * 60 + c.minute;
  const zone = timeZoneAbbreviation(now, tz);
  const span = `${asClock(s.startMinute)}-${asClock(s.endMinute)} ${zone}`;
  const dayAllowed = s.days === null || s.days.has(weekdayOf(c));
  if (dayAllowed && minute >= s.startMinute && minute < s.endMinute) {
    return { kind: 'open', span, closesAt: nextCronRun(s.down, now, tz)! };
  }
  const resumesAt = nextCronRun(s.up, now, tz)!;
  const r = civilIn(resumesAt, tz);
  const sameDay = r.year === c.year && r.month === c.month && r.day === c.day;
  const weekdaysOnly = s.days !== null && s.days.size === 5 && [1, 2, 3, 4, 5].every((d) => s.days!.has(d));
  return {
    kind: 'closed',
    when: weekdaysOnly ? `${span}, Monday to Friday,` : span,
    back: sameDay ? `at ${asClock(s.startMinute)}` : `${WEEKDAYS[weekdayOf(r)]} at ${asClock(s.startMinute)}`,
    zone: timeZoneAbbreviation(resumesAt, tz),
    resumesAt,
  };
}

/** "The platform model runs 07:45-17:00 EST and is off right now; back at 07:45" — the 503 and the window's sentence. */
function scheduledOffSentence(e: Extract<Evaluated, { kind: 'closed' }>): string {
  return `The platform model runs ${e.when} and is off right now; back ${e.back}`;
}

/** Where the Platform model's window stands at `now` (see {@link PlatformModelWindow}). */
export function platformModelWindow(now: Date = new Date()): PlatformModelWindow {
  const e = evaluate(now);
  switch (e.kind) {
    case 'disabled': return { state: 'disabled', message: PLATFORM_MODEL_DISABLED_MESSAGE, resumesAt: null, closesAt: null };
    case 'always-on': return { state: 'always-on', message: null, resumesAt: null, closesAt: null };
    case 'open': return { state: 'open', message: null, resumesAt: null, closesAt: e.closesAt.toISOString() };
    case 'closed': return { state: 'closed', message: scheduledOffSentence(e), resumesAt: e.resumesAt.toISOString(), closesAt: null };
  }
}

/** The scheduled-off answer at `now`, or null when the model is not scheduled off. */
export function platformModelScheduledOff(now: Date = new Date()): { sentence: string; providerRequired: string; resumesAt: string } | null {
  const e = evaluate(now);
  if (e.kind !== 'closed') return null;
  return {
    sentence: scheduledOffSentence(e),
    providerRequired: `The platform model is off right now (back ${e.back} ${e.zone}) — choose an AI provider and key.`,
    resumesAt: e.resumesAt.toISOString(),
  };
}

/** "Nothing answered at this address", however Node, undici or the SDK phrase it. */
const CONNECTION_FAILURE =
  /cannot connect|econnrefused|econnreset|enotfound|eai_again|etimedout|fetch failed|socket hang up|other side closed|terminated|network error/i;

/**
 * Explain a SELF-HOSTED Platform model call that failed at TCP, or undefined when
 * this is not the explanation. Resolution already refuses a request outside the
 * window, so this covers the edges: a call crossing the close, a model scaled down
 * by hand, or one still starting. Only for `openai-compatible` and a connection
 * failure — a cloud outage or a 404 keeps its own message.
 *
 * @param providerId - The RESOLVED provider that failed.
 * @param failure - The error message.
 * @param now - Injectable clock.
 */
export function platformModelScheduleNotice(providerId: string | undefined, failure: string, now: Date = new Date()): string | undefined {
  if (providerId !== OPENAI_COMPATIBLE_PROVIDER_ID || !CONNECTION_FAILURE.test(failure)) return undefined;
  const e = evaluate(now);
  if (e.kind === 'closed') return scheduledOffSentence(e);
  if (e.kind === 'open') {
    return `The platform model is scheduled to be running now (${e.span}) but is not responding. It may still be starting up — try again in a few minutes.`;
  }
  return 'The platform model is not responding. It may be switched off — ask an operator to check it.';
}
