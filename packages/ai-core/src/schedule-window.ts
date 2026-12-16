// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one schedule-window implementation: the Platform model's window
 * (`PLATFORM_MODEL_SCHEDULE_*`) and Ask's (`ASK_AGENT_SCHEDULE_*`) are both read by it.
 * It reads no environment; each caller hands it its own settings.
 *
 * A schedule is UP / DOWN, each `M H * * <dow>` with the same days and DOWN later
 * than UP (the cron-shape rule the deploy enforces too), read in an IANA zone.
 * Sentences carry the zone's CURRENT abbreviation (EST/EDT).
 */

import {
  civilIn, isUsableTimeZone, nextCronRun, parseCron, previousCronRun, timeZoneAbbreviation, weekdayOf,
  type ParsedCron,
} from '@pipeline-builder/api-core';

/** Where a schedule stands right now. */
export type ScheduleWindowState =
  /** No schedule: available at all times. */
  | 'always-on'
  /** Inside the window: available until `closesAt`. */
  | 'open'
  /** Outside the window: back at `resumesAt`. */
  | 'closed';

/** A schedule's window as clients see it. */
export interface ScheduleWindow {
  state: ScheduleWindowState;
  /** `closed`: the sentence for the user; null otherwise. */
  message: string | null;
  /** `closed`: the instant it opens again (ISO 8601, UTC). Null otherwise. */
  resumesAt: string | null;
  /** `open`: the instant it closes (ISO 8601, UTC). Null otherwise. */
  closesAt: string | null;
}

/** One schedule's settings, as read by its owner. */
export interface ScheduleWindowSettings {
  /** Who the sentence is about: "The platform model", "Ask". */
  readonly subject: string;
  /** The settings' common prefix, named in problems: `PLATFORM_MODEL_SCHEDULE`, `ASK_AGENT_SCHEDULE`. */
  readonly prefix: string;
  /** Exactly true turns the schedule on; false or null (unset) is always on. */
  readonly enabled: boolean | null;
  /** IANA zone the expressions are read in. */
  readonly timeZone: string;
  readonly up: string;
  readonly down: string;
}

/** A schedule that obeys the cron-shape rule. */
export interface Schedule {
  /** Minutes past local midnight it opens. */
  readonly startMinute: number;
  /** Minutes past local midnight it closes (later than {@link startMinute}). */
  readonly endMinute: number;
  /** Days of week (0 = Sunday) it opens on; null = every day. */
  readonly days: ReadonlySet<number> | null;
  readonly up: ParsedCron;
  readonly down: ParsedCron;
}

/** {@link parseSchedule}'s answer: the schedule, or the setting at fault (`<prefix>_UP` / `<prefix>_DOWN`) and why. */
export type ScheduleParse<P extends string = string> =
  | { ok: true; schedule: Schedule }
  | { ok: false; setting: `${P}_UP` | `${P}_DOWN`; problem: string };

const PLAIN = /^\d{1,2}$/;

/** One expression's shape problem, or its parse. */
function readOne<N extends string>(name: N, expr: string):
  { ok: true; cron: ParsedCron; minute: number } | { ok: false; setting: N; problem: string } {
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
 * setting (`<prefix>_UP` / `<prefix>_DOWN`) — exactly what a service can enforce,
 * so the deploy refuses the same.
 */
export function parseSchedule<P extends string>(up: string, down: string, prefix: P): ScheduleParse<P> {
  const upName = `${prefix}_UP` as const;
  const downName = `${prefix}_DOWN` as const;
  const u = readOne(upName, up);
  if (!u.ok) return u;
  const d = readOne(downName, down);
  if (!d.ok) return d;
  if (!sameDays(daysOf(u.cron), daysOf(d.cron))) {
    return { ok: false, setting: downName, problem: `${downName} must name the same days of week as ${upName}` };
  }
  if (d.minute <= u.minute) {
    return { ok: false, setting: downName, problem: `${downName} must be later in the day than ${upName} (a window may not cross midnight)` };
  }
  return { ok: true, schedule: { startMinute: u.minute, endMinute: d.minute, days: daysOf(u.cron), up: u.cron, down: d.cron } };
}

/** `465` → `07:45`. */
function asClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** `, Monday to Friday` for the working week; ` on Monday, Wednesday and Friday` for any other list. */
function daysPhrase(days: ReadonlySet<number>): string {
  if (days.size === 5 && [1, 2, 3, 4, 5].every((d) => days.has(d))) return ', Monday to Friday';
  const names = [...days].sort((a, b) => a - b).map((d) => WEEKDAYS[d]!);
  return ` on ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}`;
}

/**
 * The first instant after `now` at which `cron` fires. `nextCronRun` alone
 * searches from `now`'s CIVIL minute, so inside the hour after a spring-forward
 * it skips a firing that was shifted out of the gap (02:30 → 03:30 EDT) when
 * the clock already reads 03:10. Walking from two hours earlier finds it.
 */
function nextFiringAfter(cron: ParsedCron, now: Date, tz: string): Date | null {
  let next = nextCronRun(cron, new Date(now.getTime() - 2 * 3_600_000), tz);
  while (next && next.getTime() <= now.getTime()) next = nextCronRun(cron, next, tz);
  return next;
}

/** A schedule evaluated at an instant, with what its sentences need. */
export type EvaluatedSchedule =
  | { kind: 'always-on' }
  | { kind: 'open'; closesAt: Date }
  | { kind: 'closed'; sentence: string; when: string; back: string; zone: string; resumesAt: Date };

/** Where `settings` puts `now`; an unreadable schedule or zone is not a window (a service refuses to start with one). */
export function evaluateSchedule(settings: ScheduleWindowSettings, now: Date): EvaluatedSchedule {
  if (settings.enabled !== true) return { kind: 'always-on' };
  const parsed = parseSchedule(settings.up, settings.down, settings.prefix);
  const tz = settings.timeZone;
  if (!parsed.ok || !isUsableTimeZone(tz)) return { kind: 'always-on' };
  const s = parsed.schedule;
  const c = civilIn(now, tz);
  const span = `${asClock(s.startMinute)}-${asClock(s.endMinute)} ${timeZoneAbbreviation(now, tz)}`;
  // Open iff UP fired more recently than DOWN, compared as INSTANTS, not civil
  // minutes: on the fall-back day a DOWN in the repeated hour has already fired
  // the first time round, so the second pass through that hour stays closed;
  // on the spring-forward day an UP in the gap opens when the cron actually
  // fires (the same instant `resumesAt` names), not as soon as the clock is past it.
  const lastUp = previousCronRun(s.up, now, tz);
  const lastDown = previousCronRun(s.down, now, tz);
  if (lastUp && (!lastDown || lastUp.getTime() > lastDown.getTime())) {
    return { kind: 'open', closesAt: nextFiringAfter(s.down, now, tz)! };
  }
  const resumesAt = nextFiringAfter(s.up, now, tz)!;
  const r = civilIn(resumesAt, tz);
  const sameDay = r.year === c.year && r.month === c.month && r.day === c.day;
  const when = s.days === null ? span : `${span}${daysPhrase(s.days)},`;
  const back = sameDay ? `at ${asClock(s.startMinute)}` : `${WEEKDAYS[weekdayOf(r)]} at ${asClock(s.startMinute)}`;
  return {
    kind: 'closed',
    // "The platform model runs 07:45-17:00 EST and is off right now; back at 07:45"
    sentence: `${settings.subject} runs ${when} and is off right now; back ${back}`,
    when,
    back,
    zone: timeZoneAbbreviation(resumesAt, tz),
    resumesAt,
  };
}

/** Where a schedule's window stands at `now` (see {@link ScheduleWindow}). */
export function scheduleWindow(settings: ScheduleWindowSettings, now: Date = new Date()): ScheduleWindow {
  const e = evaluateSchedule(settings, now);
  switch (e.kind) {
    case 'always-on': return { state: 'always-on', message: null, resumesAt: null, closesAt: null };
    case 'open': return { state: 'open', message: null, resumesAt: null, closesAt: e.closesAt.toISOString() };
    case 'closed': return { state: 'closed', message: e.sentence, resumesAt: e.resumesAt.toISOString(), closesAt: null };
  }
}

/**
 * "at 10:00 EST" when `at` falls on `now`'s civil day in the schedule's zone,
 * else "Friday at 10:00 EST": when a window comes back, for a sentence about an
 * instant this schedule did not itself compute (Ask's window joined with the
 * Platform model's, ask-window `askAnswerWindow`).
 */
export function backPhrase(settings: ScheduleWindowSettings, at: Date, now: Date): string {
  const tz = settings.timeZone;
  const r = civilIn(at, tz);
  const c = civilIn(now, tz);
  const clock = asClock(r.hour * 60 + r.minute);
  const sameDay = r.year === c.year && r.month === c.month && r.day === c.day;
  return `${sameDay ? `at ${clock}` : `${WEEKDAYS[weekdayOf(r)]} at ${clock}`} ${timeZoneAbbreviation(at, tz)}`;
}
