// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  instantOfCivil, isUsableTimeZone, orgRetentionWindowFromSettings, parseDateRange, type RetentionKind, type RetentionWindow,
} from '@pipeline-builder/api-core';
import { reportingService } from '@pipeline-builder/pipeline-data';

/**
 * Resolve the per-org retention window (width cap + `from` floor) for the given
 * retention `kind`. Self-contained: reads reporting's own `dora_settings` via
 * `getReportingSettings` (never pipeline-data resolver internals).
 */
export async function resolveOrgRetentionWindow(
  orgId: string,
  kind: RetentionKind,
  retentionOrgId: string,
  now: number = Date.now(),
): Promise<RetentionWindow> {
  const s = await reportingService.getReportingSettings(orgId, retentionOrgId);
  return orgRetentionWindowFromSettings(s, kind, now);
}

/**
 * Floor an already-parsed `[from,to]` at the retention horizon: `from =
 * max(from, minFromMs)`, never moving `from` past `to`. `minFromMs <= 0` (or a
 * non-finite value) = unlimited ⇒ the range is returned unchanged.
 */
export function floorFrom(
  range: { from: string; to: string },
  minFromMs: number,
): { from: string; to: string } {
  if (!(minFromMs > 0)) return range;
  const fromMs = Date.parse(range.from);
  if (!Number.isFinite(fromMs) || fromMs >= minFromMs) return range;
  const toMs = Date.parse(range.to);
  const floored = Number.isFinite(toMs) ? Math.min(minFromMs, toMs) : minFromMs;
  return { from: new Date(floored).toISOString(), to: range.to };
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * One parsed bound as an ISO instant. A date-only `YYYY-MM-DD` (what the
 * dashboard's date pickers send) is that day's midnight in `tz` — the request's
 * bucketing zone, as the flow, delivery, security and insights reports already
 * read it — so the execution and plugin reports stop cutting a day at UTC
 * midnight (18:00 in Chicago). No `tz`, or an unusable one, is UTC, as before.
 * Anything else is a full timestamp and is passed through unchanged.
 */
function boundInstant(value: string, tz: unknown): string {
  const m = DATE_ONLY.exec(value);
  if (m) {
    const zone = typeof tz === 'string' && isUsableTimeZone(tz) ? tz : 'UTC';
    return instantOfCivil({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }, zone).toISOString();
  }
  return value;
}

/** Parse `?from&to` against an already-resolved window: width-capped, then floored.
 *  Date-only bounds are read in the request's `?tz=` (see {@link boundInstant}). */
export function cutRange(
  query: Record<string, unknown>,
  win: RetentionWindow,
): { from: string; to: string } | { error: string } {
  const range = parseDateRange(query, { maxRangeMs: win.maxRangeMs });
  if ('error' in range) return range;
  return floorFrom({ from: boundInstant(range.from, query.tz), to: boundInstant(range.to, query.tz) }, win.minFromMs);
}
