// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Mongo expressions and update stages the quota counters are written with.
 * Pure builders: no query runs here. Kept together because the admission
 * filters and the update stages must branch on the same period boundaries; the
 * updates that compose them are in `quota-service.ts`.
 */

import type { QuotaType } from '@pipeline-builder/api-core';
import { defaultLimitExpr, effectiveLimitExpr, enforcedLimitExpr } from '../helpers/quota-helpers.js';

/**
 * The `$set` stage every increment runs: add `amount` to `usage.<type>.used`,
 * but treat an EXPIRED period as if `used` were 0 and advance `resetAt` by
 * `resetDays` in the same breath.
 *
 * Driven entirely by `$$NOW` so the stage and the caller's filter `$expr` see
 * the exact same server-side timestamp, and so the period boundary is set by
 * Mongo rather than by a captured `new Date()` on whichever API node handled
 * the request.
 *
 * The `$ifNull` around `used` is load-bearing: a subdoc with `resetAt` set but
 * `used` ABSENT made `$add` yield null, so `used` was written as null and every
 * later `$add: [null, amount]` stayed null — the counter silently stopped
 * incrementing AND stopped enforcing.
 *
 * Shared by the flat-org increment and the own-counter half of the pooled one
 * (the root's own row, or a team's attribution row), so they can never drift on
 * period roll-over.
 */
export function resetIfExpiredStage(quotaType: QuotaType, amount: number, resetDays: number): Record<string, unknown> {
  const usagePath = `usage.${quotaType}`;
  const expired = { $lte: [`$${usagePath}.resetAt`, '$$NOW'] };
  const limitNow = currentLimitExpr(quotaType);
  return {
    $set: {
      [`${usagePath}.used`]: {
        $cond: { if: expired, then: amount, else: { $add: [{ $ifNull: [`$${usagePath}.used`, 0] }, amount] } },
      },
      [`${usagePath}.resetAt`]: {
        $cond: {
          if: expired,
          then: { $dateAdd: { startDate: '$$NOW', unit: 'day', amount: resetDays } },
          else: `$${usagePath}.resetAt`,
        },
      },
      // CAPTURE THE CAP at the period boundary, in the same atomic update that
      // rolls the counter — so the snapshot and the window can never disagree.
      // Every reader then takes `max(snapshot, current)` (`effectiveLimit`, and
      // `liveFitsExpr` in the increment filters), which is what stops a
      // mid-period downgrade stranding an account over a cap it already spent
      // against (a month-long refusal for `cpuCredits`, which rolls monthly).
      // Mid-period the snapshot is left alone: an UPGRADE still lands
      // immediately because the max picks the larger. The cap captured is the
      // one the filter enforced — the TIER preset when no limit is stored, not
      // the absent field, which left no snapshot and let a mid-period downgrade
      // strand the account.
      [`${usagePath}.limitAtPeriodStart`]: {
        $cond: {
          if: expired,
          then: limitNow,
          else: { $ifNull: [`$${usagePath}.limitAtPeriodStart`, limitNow] },
        },
      },
    },
  };
}

/**
 * The org's current limit as the increment filters read it: the stored cap, or
 * its TIER preset when none is stored ({@link defaultLimitExpr}). The one
 * spelling every filter and snapshot capture uses.
 */
export function currentLimitExpr(quotaType: QuotaType): unknown {
  return { $ifNull: [`$quotas.${quotaType}`, defaultLimitExpr(quotaType)] };
}

/**
 * Does an increment of `amount` into a LIVE period fit? The period binds on the
 * {@link effectiveLimitExpr} (caps only rise mid-period) of the current limit
 * and the counter's `limitAtPeriodStart`: unlimited if that is -1, otherwise
 * `used + amount` under it widened by the type's soft band
 * ({@link enforcedLimitExpr}). An EXPIRED period starts afresh at the current
 * limit, so its branch uses `enforcedLimitExpr(quotaType, limitExpr)` directly.
 *
 * Before this the filters bound on the CURRENT limit alone, so the snapshot the
 * update stage carefully captures was read by the status views and ignored by
 * enforcement: after a mid-period downgrade from 1000 to 100, an account at 400
 * read `allowed: true, remaining: 600` and had every reservation refused — the
 * exact stranding the snapshot exists to prevent, for a month on `cpuCredits`.
 */
export function liveFitsExpr(quotaType: QuotaType, limitExpr: unknown, counterPath: string, amount: number): unknown {
  const effective = effectiveLimitExpr(limitExpr, `$${counterPath}.limitAtPeriodStart`);
  // `$ifNull` like the update stages: a subdoc with `resetAt` set but `used`
  // ABSENT made `$add` yield null, so `used` was written as null and every later
  // `$add: [null, amount]` stayed null — the counter silently stopped
  // incrementing AND stopped enforcing.
  const after = { $add: [{ $ifNull: [`$${counterPath}.used`, 0] }, amount] };
  return { $or: [{ $eq: [effective, -1] }, { $lte: [after, enforcedLimitExpr(quotaType, effective)] }] };
}

/**
 * The pooled-counter half of a pooled increment, as one `$set` stage over the
 * ROOT document: add `amount` to `poolUsage.<type>`, rolling an expired period
 * exactly like {@link resetIfExpiredStage}.
 *
 * A counter that has never started (no `resetAt`) is SEEDED from the root's own
 * live usage — that is what the account consumed while it was still flat, and
 * starting the pool at 0 would hand a fresh allowance to an org the moment it
 * created its first team. The seeded counter inherits the own period's
 * `resetAt` so the two roll over together.
 *
 * Every expression reads the PRE-update document, so the same stage composes
 * with the own-usage stage in one update when the root itself is the caller.
 */
export function poolIncrementStage(quotaType: QuotaType, amount: number, resetDays: number): Record<string, unknown> {
  const pool = `poolUsage.${quotaType}`;
  const own = `usage.${quotaType}`;
  const started = poolStartedExpr(quotaType);
  const expired = { $lte: [`$${pool}.resetAt`, '$$NOW'] };
  const ownLive = { $gt: [`$${own}.resetAt`, '$$NOW'] };
  const nextReset = { $dateAdd: { startDate: '$$NOW', unit: 'day', amount: resetDays } };
  const limitNow = currentLimitExpr(quotaType);
  return {
    $set: {
      [`${pool}.used`]: {
        $cond: {
          if: started,
          then: { $cond: { if: expired, then: amount, else: { $add: [{ $ifNull: [`$${pool}.used`, 0] }, amount] } } },
          else: { $add: [{ $cond: { if: ownLive, then: { $ifNull: [`$${own}.used`, 0] }, else: 0 } }, amount] },
        },
      },
      [`${pool}.resetAt`]: {
        $cond: {
          if: started,
          then: { $cond: { if: expired, then: nextReset, else: `$${pool}.resetAt` } },
          else: { $cond: { if: ownLive, then: `$${own}.resetAt`, else: nextReset } },
        },
      },
      // The pooled counter captures its period's cap exactly as the per-org one
      // does. A root with teams is the account most likely to BUY and CANCEL
      // packs, so it is the population most exposed to a mid-period reduction
      // stranding it over a cap it already spent against — leaving the pooled
      // half unprotected would have put the protection on the wrong counter.
      [`${pool}.limitAtPeriodStart`]: {
        $cond: {
          if: { $and: [started, { $not: expired }] },
          then: { $ifNull: [`$${pool}.limitAtPeriodStart`, limitNow] },
          else: limitNow,
        },
      },
    },
  };
}

/** `$expr`: has the root's pooled counter for `quotaType` started (its `resetAt` is a date)? */
export function poolStartedExpr(quotaType: QuotaType): Record<string, unknown> {
  return { $eq: [{ $type: `$poolUsage.${quotaType}.resetAt` }, 'date'] };
}

/**
 * Replace `poolUsage.<type>` with `next` ONLY when that counter has started;
 * otherwise leave the whole `poolUsage` field exactly as it was. Written over
 * the top-level field on purpose: a dotted `$set` whose value is missing still
 * materialises empty parent objects, which would stamp `poolUsage: { <type>: {} }`
 * onto every flat org a refund or increment touched.
 */
function onStartedPoolStage(quotaType: QuotaType, next: unknown): Record<string, unknown> {
  return {
    $set: {
      poolUsage: {
        $cond: {
          if: poolStartedExpr(quotaType),
          then: { $mergeObjects: ['$poolUsage', { [quotaType]: next }] },
          else: '$poolUsage',
        },
      },
    },
  };
}

/**
 * The flat-path increment's companion: when the org still holds a STARTED
 * pooled counter, move it by the same `amount` (rolling an expired period
 * exactly as {@link poolIncrementStage} does). No enforcement — the flat path
 * binds on the org's own row — only bookkeeping.
 *
 * A root drops to the flat path while it holds a pool counter whenever it has
 * no live teams for a moment (its last team was deleted or moved out) and when
 * its pooled resolution failed (`resolveIncrementRoot` → own limits). The
 * counter is NOT reseeded when the root is pooled again (it is already
 * started), so every unit charged on the flat path in between was missing from
 * it: a root at 60 own / pool 50 that re-gained a team was admitted 50 more
 * against a cap of 100 — the account ended the period at 110+.
 */
export function followStartedPoolStage(quotaType: QuotaType, amount: number, resetDays: number): Record<string, unknown> {
  const pool = `poolUsage.${quotaType}`;
  const { $set } = poolIncrementStage(quotaType, amount, resetDays) as { $set: Record<string, unknown> };
  return onStartedPoolStage(quotaType, {
    used: $set[`${pool}.used`],
    resetAt: $set[`${pool}.resetAt`],
    limitAtPeriodStart: $set[`${pool}.limitAtPeriodStart`],
  });
}

/** Subtract `amount` from a STARTED pooled counter (floored at 0); an unstarted one is left alone. */
export function subtractStartedPoolStage(quotaType: QuotaType, amount: number): Record<string, unknown> {
  const pool = `poolUsage.${quotaType}`;
  return onStartedPoolStage(quotaType, {
    $mergeObjects: [`$${pool}`, { used: { $max: [0, { $subtract: [{ $ifNull: [`$${pool}.used`, 0] }, amount] }] } }],
  });
}

/**
 * The filter `$expr` admitting a pooled increment: the ROOT's limit (its tier's
 * preset when unset) is unlimited, or the pool's CURRENT usage — 0 for an
 * expired period, the seed for an unstarted one — plus `amount` fits under the
 * ENFORCED cap. A LIVE pool period binds on {@link liveFitsExpr} (its
 * `limitAtPeriodStart` snapshot honoured); an expired or unstarted one starts
 * at the current limit. Mirrors {@link poolIncrementStage}'s branches exactly,
 * so the check and the write can never disagree about which period they are in.
 */
export function poolFitsExpr(quotaType: QuotaType, amount: number): Record<string, unknown> {
  const pool = `poolUsage.${quotaType}`;
  const own = `usage.${quotaType}`;
  const limitExpr = currentLimitExpr(quotaType);
  const freshCap = enforcedLimitExpr(quotaType, limitExpr);
  const started = poolStartedExpr(quotaType);
  const live = { $and: [started, { $gt: [`$${pool}.resetAt`, '$$NOW'] }] };
  const unstartedUsed = { $cond: { if: { $gt: [`$${own}.resetAt`, '$$NOW'] }, then: { $ifNull: [`$${own}.used`, 0] }, else: 0 } };
  return {
    $or: [
      { $eq: [limitExpr, -1] },
      // Live pool period: current pooled usage under the period's effective cap.
      { $and: [live, liveFitsExpr(quotaType, limitExpr, pool, amount)] },
      // Expired pool period: the amount alone, against the current limit.
      { $and: [started, { $not: [live] }, { $lte: [amount, freshCap] }] },
      // Unstarted pool: seeded from the root's own live usage, current limit.
      { $and: [{ $not: [started] }, { $lte: [{ $add: [unstartedUsed, amount] }, freshCap] }] },
    ],
  };
}
