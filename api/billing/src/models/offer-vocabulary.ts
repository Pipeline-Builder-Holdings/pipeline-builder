// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offer vocabulary, in its own dependency-free module so the Mongoose
 * model and the request schemas (validation/schemas.ts) enumerate it from ONE
 * list without the schemas importing the model.
 */

/**
 * THREE offer types, not one.
 *
 *  - `upgrade` — move a tier. The only type a percentage suits, and the
 *    only one carrying a renewal cliff when discounted.
 *  - `pack` — add capacity on one dimension. Structurally hard to discount
 *    meaningfully, so usually offered at list.
 *  - `compose` — a basket sized to the dimensions actually under pressure, for
 *    an account whose usage has outgrown its tier while its headcount has not.
 *    Needs no discount, which makes it the cheapest to make and the safest to
 *    get wrong.
 */
export const OFFER_TYPES = ['upgrade', 'pack', 'compose'] as const;
export type OfferType = (typeof OFFER_TYPES)[number];

/**
 * Terminal and non-terminal states an offer can be in.
 *
 * `declined` exists separately from `expired`, and that distinction is "the
 * single most valuable thing the outcome log measures": redemption is the only action
 * today, so "never saw it" and "said no" are the same row — and the lengthened quiet
 * window after a decline is unimplementable without telling them apart.
 *
 * `suppressed` and `withdrawn` are also separate, and were briefly the same
 * value. `suppressed` means NO OFFER WAS MADE — the row records why the rules
 * declined, and the account never heard anything. `withdrawn` means an offer WAS
 * made and an operator pulled it back. Collapsing them would make
 * "withdraw everything the agent did in the last hour" unanswerable, because the
 * result would be indistinguishable from the accounts it had declined to offer.
 */
export const OFFER_STATUSES = ['sent', 'redeemed', 'declined', 'expired', 'suppressed', 'withdrawn'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

/** Who made a decision: the daily cycle, or an operator's manual run for one account. */
export const OFFER_SOURCES = ['agent', 'manual'] as const;
export type OfferSource = (typeof OFFER_SOURCES)[number];

/**
 * Why no offer was made. Each is counted separately.
 *
 * `held` is the interesting one: the hold decision makes declining to offer a legitimate
 * OUTCOME rather than an absence — "offer when this is the best offer expected
 * within the window, not merely when an offer is permitted" — so a hold carries
 * the date it expects the better offer by, and the outcome measurement can ask whether holds
 * were vindicated.
 */
export const SUPPRESSION_REASONS = [
  'offers_disabled_instance',
  'offers_disabled_account',
  'quiet_period',
  'holdout',
  'held_better_offer',
  'incomplete_profile',
  'no_rule_matched',
  'negative_ev',
  'budget_exhausted',
  'preflight_refused',
  /**
   * The account is currently FRUSTRATED.
   *
   * The one signal in the offers path that no counter can produce, and the only thing
   * the model is allowed to affect — it suppresses, and it can do nothing else.
   * A separate reason rather than folding into `negative_ev` because "we did not
   * sell to them because they are unhappy with us" is a different operational
   * fact from "the arithmetic said no", and the second would hide the first.
   */
  'account_frustrated',
  /**
   * The account is DISENGAGING — most of its held seats sit unused. Pressure on
   * a cap there is a churn save, not an expansion, so no pack or basket is
   * offered. Its own reason so it is not hidden inside `no_rule_matched`.
   */
  'account_disengaging',
] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];
