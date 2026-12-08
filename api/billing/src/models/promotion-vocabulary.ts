// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The promotion vocabulary, in its own dependency-free module so the Mongoose
 * model and the request schemas (validation/schemas.ts) enumerate it from ONE
 * list without the schemas importing the model.
 */

/** Lifecycle events a promotion can auto-grant on. `manual` = admin-triggered only.
 *  `referral` = two-sided: a new org subscribing with a referral code records a
 *  pending referral, and BOTH sides are credited once the referee first pays.
 *  Only `subscription_created` / `plan_change` are batch-backfilled. */
export const PROMOTION_EVENTS = ['subscription_created', 'plan_change', 'manual', 'referral'] as const;
export type PromotionEvent = (typeof PROMOTION_EVENTS)[number];

/** `onetime` grants once; `recurring` re-grants each billing period,
 *  re-granted from the periodic reconcile/metering path with period-keyed idempotency. */
export const PROMOTION_KINDS = ['onetime', 'recurring'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];

/** Credit magnitude unit. `dollar` = CENTS; `percent` = percent-of-plan-price (mirrors
 *  the discount codec) — resolved to cents at grant time (`promotionCreditCents`). */
export const PROMOTION_UNITS = ['dollar', 'percent'] as const;
export type PromotionUnit = (typeof PROMOTION_UNITS)[number];
