// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offer record.
 *
 * "The record is the point. It is what the admin surface lists, what the audit
 * trail references, what the rules are retuned from, and what answers 'why did this
 * account get this?' without re-running anything."
 *
 * Every offer gets a row — including the ones that were NOT made. A held slot
 * and a suppressed account are rows with a reason, not absences:
 * "offers suppressed and why, PER REASON" is a product metric, because a feature
 * suppressing almost everything is misconfigured rather than careful, and that
 * is only visible if each reason is counted separately.
 */

import mongoose, { Schema } from 'mongoose';
import { OFFER_STATUSES, OFFER_TYPES, SUPPRESSION_REASONS, type OfferStatus, type OfferType, type SuppressionReason } from './offer-vocabulary.js';

export { OFFER_STATUSES, OFFER_TYPES, SUPPRESSION_REASONS, type OfferStatus, type OfferType, type SuppressionReason };

export interface OfferDocument extends mongoose.Document {
  /** The ACCOUNT root — offers are made to accounts, not to teams. */
  orgId: string;
  offerType: OfferType;
  /** Plan tier for `upgrade`, bundle id for `pack`, the basket for `compose`. */
  targetTier?: string;
  targetBundles: Array<{ bundleId: string; quantity: number }>;
  /**
   * WHICH SIGNALS FIRED, verbatim. The answer to "why did this account get
   * this?", and the thing that makes an offer defensible after the fact rather
   * than reconstructible by re-running a rule set that has since changed.
   */
  rationale: string[];
  /** The discount this offer carries, if any. A `compose` usually carries none. */
  discountId?: string;
  amountCents: number;
  /** The campaign the grant spends from, so budget burn-down is attributable. */
  campaign?: string;
  status: OfferStatus;
  /** When it was SENT — the clock the 45-day offer rate is measured from. */
  sentAt?: Date;
  /** Must be SHORTER than the quiet period, or the rate is undefined. */
  expiresAt?: Date;
  resolvedAt?: Date;
  /**
   * Set when NO offer was made. Mutually exclusive with `status: 'sent'` — a
   * row is either an offer or a record of why there wasn't one.
   */
  suppressedReason?: SuppressionReason;
  /** For `held_better_offer`: when the better offer is expected. */
  holdUntil?: Date;
  /** True when the account is in the measurement holdout. */
  holdout: boolean;
  /** `agent` or `manual` — mixing them silently corrupts the only measurement that matters. */
  source: 'agent' | 'manual';
  /**
   * WHO decided: `OFFERS_AGENT_ACTOR_ID` for the cycle, the operator's
   * actor id for a manual trigger.
   *
   * Named rather than left as the generic system actor, because "why did this
   * account get this?" is the only question anybody will ask about this feature
   * and the system actor cannot answer it — the trail shows system work, of
   * which this deployment does a great deal. It is also what makes the agent's
   * work revocable as a SET rather than one row at a time.
   *
   * Carried ALONGSIDE `source` rather than instead of it: `source` says which
   * PATH produced the row, this says which actor, and a future second automated
   * granter would share the path while needing its own name.
   */
  actorId: string;
  /** The cycle that produced this row, for idempotency. */
  cycleKey: string;
  /**
   * The copy the account was actually shown, stored rather than re-derived.
   *
   * The in-app card, the email and the admin surface must all say the same
   * sentence, and a card that re-renders from today's catalogue would quietly
   * restate last month's offer at this month's price. It is also the honest
   * answer to "what exactly did we tell them?" — which `rationale` (why) does
   * not give.
   *
   * Absent on a suppression row: nothing was said.
   */
  subject?: string;
  body?: string;
  /**
   * When the account DISMISSED the card, server-side.
   *
   * Server-side because the frequency cap is: a `localStorage` dismissal is
   * per-browser and per-device, so the same offer reappears on a laptop. The cap
   * and the UI's memory have to be one record.
   *
   * Distinct from `declined` on purpose — dismissing is "not now", declining is
   * "no", and the lengthened quiet window applies only to the second.
   */
  dismissedAt?: Date;
  /** Free text the account gave when declining, when it gave any. */
  declineReason?: string;
  /**
   * What the account actually BOUGHT, when it converted — a tier id or a bundle
   * id.
   *
   * Recorded against the offer rather than inferred later, because "offered-SKU
   * against bought-SKU" is one of the two measures that decide whether the
   * TARGETING is right rather than merely active: an account that converts to a
   * DIFFERENT SKU is a targeting failure wearing a conversion win, and nothing
   * else in the data distinguishes the two.
   */
  boughtSku?: string;
  /**
   * Milliseconds from send to conversion — the other of those two measures.
   *
   * Stored rather than derived from `sentAt`/`resolvedAt` because those two can
   * both move for reasons unrelated to the conversion (a withdrawal, a sweep),
   * and an elapsed time computed from a rewritten pair is not a measurement.
   */
  conversionMs?: number;
  /**
   * The frustration signal as this decision saw it. Read only for a decision
   * the rules were about to SEND (it can only suppress), so `consulted: false`
   * on every other row. `degraded` tells "sent because content" from "sent
   * because the model was down or capped"; `promptVersion` ties a shift in
   * `account_frustrated` to the prompt that caused it. Absent on a row the
   * cycle never recorded a signal for.
   */
  signal?: OfferSignal;
  /**
   * The id of the inbox notice that announced this offer, so a withdraw or an
   * expiry can recall it rather than leave a quoted price in the inbox.
   */
  inboxMessageId?: string;
  /**
   * SHA-256 of the one-click unsubscribe token in this offer's email (RFC
   * 8058), and when it stops working. The token itself is never stored: only
   * the mail holds it.
   */
  unsubscribeTokenHash?: string;
  unsubscribeExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** The frustration signal recorded on a decision (see `OfferDocument.signal`). */
export interface OfferSignal {
  consulted: boolean;
  degraded: boolean;
  frustrated: boolean;
  confidence: number;
  /** Null when not consulted or the read was unreachable. */
  promptVersion: string | null;
}

const offerSchema = new Schema<OfferDocument>(
  {
    orgId: { type: String, required: true },
    offerType: { type: String, enum: OFFER_TYPES, required: true },
    targetTier: { type: String, default: undefined },
    targetBundles: {
      type: [{ bundleId: { type: String, required: true }, quantity: { type: Number, required: true, min: 1 } }],
      default: [],
    },
    rationale: { type: [String], default: [] },
    discountId: { type: String, default: undefined },
    amountCents: { type: Number, default: 0, min: 0 },
    campaign: { type: String, default: undefined },
    status: { type: String, enum: OFFER_STATUSES, required: true },
    sentAt: { type: Date, default: undefined },
    expiresAt: { type: Date, default: undefined },
    resolvedAt: { type: Date, default: undefined },
    suppressedReason: { type: String, enum: SUPPRESSION_REASONS, default: undefined },
    holdUntil: { type: Date, default: undefined },
    holdout: { type: Boolean, default: false },
    source: { type: String, enum: ['agent', 'manual'], default: 'agent' },
    actorId: { type: String, required: true },
    cycleKey: { type: String, required: true },
    subject: { type: String, default: undefined, maxlength: 200 },
    body: { type: String, default: undefined, maxlength: 4000 },
    dismissedAt: { type: Date, default: undefined },
    declineReason: { type: String, default: undefined, maxlength: 500 },
    boughtSku: { type: String, default: undefined, maxlength: 128 },
    conversionMs: { type: Number, default: undefined, min: 0 },
    signal: {
      type: {
        _id: false,
        consulted: { type: Boolean, required: true },
        degraded: { type: Boolean, required: true },
        frustrated: { type: Boolean, required: true },
        confidence: { type: Number, required: true, min: 0, max: 1 },
        promptVersion: { type: String, default: null, maxlength: 64 },
      },
      default: undefined,
    },
    inboxMessageId: { type: String, default: undefined, maxlength: 64 },
    unsubscribeTokenHash: { type: String, default: undefined, maxlength: 64 },
    unsubscribeExpiresAt: { type: Date, default: undefined },
  },
  { collection: 'offers', timestamps: true },
);

/**
 * ONE ROW PER (ORG, CYCLE) — the per-cycle idempotency key.
 *
 * A cycle that runs twice, or two replicas that both won the lock, cannot
 * produce two offers for one account: the second loses on insert. That matters
 * more here than for the profile store, because this row is paired with a
 * discount grant — a duplicate is money.
 */
offerSchema.index({ orgId: 1, cycleKey: 1 }, { unique: true });

/** The quiet-period read: this account's SENT offers, newest first. */
offerSchema.index({ orgId: 1, sentAt: -1 });

/** The account's own surface: "is there a live offer for me right now?" */
offerSchema.index({ orgId: 1, status: 1, expiresAt: -1 });

/** The EXPIRY sweep: open offers whose clock has run out, oldest first. */
offerSchema.index({ status: 1, expiresAt: 1 });

/**
 * The actor recall: everything ONE actor did, newest first.
 *
 * "Withdraw everything the agent did in the last hour" is this index plus a
 * date bound — which is the point of naming the actor at all.
 */
offerSchema.index({ actorId: 1, createdAt: -1 });

/** The one-click unsubscribe lookup: one row per emailed token. */
offerSchema.index({ unsubscribeTokenHash: 1 }, { unique: true, sparse: true });

/** The admin surface and the per-reason outcome counts. */
offerSchema.index({ createdAt: -1 });
offerSchema.index({ orgId: 1, createdAt: -1 });
offerSchema.index({ source: 1, createdAt: -1 });
offerSchema.index({ status: 1, createdAt: -1 });
offerSchema.index({ suppressedReason: 1, createdAt: -1 });

export const Offer =
  (mongoose.models.Offer as mongoose.Model<OfferDocument>) ||
  mongoose.model<OfferDocument>('Offer', offerSchema);
