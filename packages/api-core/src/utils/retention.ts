// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The reporting-retention bounds, shared by billing (which computes and pushes
 * an org's effective entitlement), reporting (which accepts it and caps report
 * ranges) and the data layer (which sweeps).
 */
export const RETENTION_MIN_DAYS = 1;
/** Absolute ceiling (days) for retained data and report ranges. */
export const RETENTION_MAX_DAYS = 730;
/** The "keep forever" sentinel an unlimited tier carries. */
export const RETENTION_UNLIMITED = -1;

const MS_PER_DAY = 86_400_000;

/** Clamp a retention to the ceiling; the unlimited sentinel passes through. */
export function clampRetentionDays(days: number): number {
  return days === RETENTION_UNLIMITED ? RETENTION_UNLIMITED : Math.min(days, RETENTION_MAX_DAYS);
}

/**
 * Validate an untrusted retention value: the unlimited sentinel, or an integer
 * ≥ 1 clamped to the ceiling. Anything else (non-integer, 0, < -1) → `null`.
 */
export function normalizeRetentionDays(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value === RETENTION_UNLIMITED) return RETENTION_UNLIMITED;
  if (value < RETENTION_MIN_DAYS) return null;
  return clampRetentionDays(value);
}

/**
 * The org whose retention governs a request's reports: the account ROOT.
 * Retention is a billing entitlement that billing syncs onto the root only, so a
 * team must read its root's window (else it'd be capped at the env default while
 * the account paid for more). The root comes from the verified JWT
 * (`rootOrganizationId`, absent on a flat org). A sysadmin acting on another org
 * via the header override carries claims about their OWN org, so they read the
 * target org's own row.
 */
export function retentionOrgIdFor(
  req: { user?: { isSuperAdmin?: boolean; organizationId?: string; rootOrganizationId?: string } },
  orgId: string,
): string {
  const user = req.user;
  if (!user || user.isSuperAdmin === true || user.organizationId !== orgId) return orgId;
  return user.rootOrganizationId ?? orgId;
}

/** Which retention window a report reads against. */
export type RetentionKind = 'event' | 'dora';

/**
 * The retention-relevant fields of the org's reporting settings: the per-org
 * override (null when unset) and the env default for each window — the
 * override wins when present.
 */
export interface RetentionSettings {
  eventRetentionDays: number | null;
  doraRetentionDays: number | null;
  defaultEventRetentionDays: number;
  defaultDoraRetentionDays: number;
}

/**
 * The retention horizon a per-org report is bounded to.
 *
 * - `maxRangeMs` — the maximum `[from,to]` WIDTH (ms). Narrows `parseDateRange`'s
 *   absolute 730-day ceiling to the org's effective entitlement.
 * - `minFromMs` — the earliest `from` (epoch ms) a report may read: `now −
 *   effectiveRetentionDays·day`. `0` = unlimited (`-1`) ⇒ NO floor. Routes floor
 *   the requested `from` at this value so the returned window reflects the
 *   retention horizon (not just its width), and the frontend can render a
 *   truncation banner by comparing requested-vs-returned.
 */
export interface RetentionWindow {
  maxRangeMs: number;
  minFromMs: number;
}

/**
 * The org's effective retention (days) for `kind`: the per-org override
 * (billing-synced tier baseline + retention bundles) falling back to the env
 * default. `-1` = unlimited.
 */
export function effectiveRetentionDays(s: RetentionSettings, kind: RetentionKind): number {
  return kind === 'dora'
    ? (s.doraRetentionDays ?? s.defaultDoraRetentionDays)
    : (s.eventRetentionDays ?? s.defaultEventRetentionDays);
}

/**
 * The widest `[from,to]` span (days) a report may cover under an effective
 * retention of `effDays`: the retention itself, clamped to the absolute
 * {@link RETENTION_MAX_DAYS} ceiling (unlimited `-1` ⇒ the ceiling).
 */
export function maxRangeDaysFor(effDays: number): number {
  return effDays === RETENTION_UNLIMITED ? RETENTION_MAX_DAYS : clampRetentionDays(effDays);
}

/**
 * Compute the retention window (width cap + `from` floor) for the requested
 * `kind` from an ALREADY-FETCHED settings row. The effective retention is the
 * per-org override (billing-synced tier baseline + retention bundles — billing
 * is its only writer) falling back to the env default. `-1` = unlimited →
 * width clamps to the absolute ceiling (never infinity) and the floor is dropped
 * (`minFromMs = 0`).
 *
 * Reporting's routes and pipeline's scorecard both read through this, so a
 * scorecard and `/dora` floor the same window.
 */
export function orgRetentionWindowFromSettings(
  s: RetentionSettings,
  kind: RetentionKind,
  now: number = Date.now(),
): RetentionWindow {
  const eff = effectiveRetentionDays(s, kind);
  const maxRangeMs = maxRangeDaysFor(eff) * MS_PER_DAY;
  const minFromMs = eff === RETENTION_UNLIMITED ? 0 : Math.max(0, now - eff * MS_PER_DAY);
  return { maxRangeMs, minFromMs };
}
