// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `STRIPE_PRICE_MAP` in one place: how its `{skuId}_{interval}` keys are built
 * and reversed, and which line item of a Stripe subscription is the plan. Plans
 * and bundles share the map, so a reversed sku says nothing about which it is
 * until it is looked up in the catalog.
 *
 * Takes the map as an argument rather than importing `../config.js`: the Stripe
 * provider must load without a Mongo URI.
 */

import { BILLING_INTERVALS, type BillingInterval } from '@pipeline-builder/api-core';
import { getBillingConfig } from '../config/billing-config.js';

export type StripePriceMap = Readonly<Record<string, string>>;

/** A plan or bundle id at one billing interval. */
export interface StripeSku {
  skuId: string;
  interval: BillingInterval;
}

/** The `STRIPE_PRICE_MAP` key of a plan or bundle at an interval. */
export function stripePriceKey(skuId: string, interval: BillingInterval): string {
  return `${skuId}_${interval}`;
}

/** The sku a Stripe price belongs to; null for an unmapped price or a malformed key. */
export function skuOfStripePrice(priceMap: StripePriceMap, priceId: string | undefined): StripeSku | null {
  if (!priceId) return null;
  for (const [key, id] of Object.entries(priceMap)) {
    if (id !== priceId) continue;
    // The LAST underscore: sku ids contain underscores themselves.
    const idx = key.lastIndexOf('_');
    const interval = BILLING_INTERVALS.find((i) => i === key.slice(idx + 1));
    if (idx > 0 && interval) return { skuId: key.slice(0, idx), interval };
  }
  return null;
}

/**
 * Split a subscription's line items into the plan and everything else.
 *
 * Found by PRICE, not position: Stripe's `items` is typed as a list of items
 * each with a price, with no stated order, so nothing says the plan comes first.
 * Reading a bundle at `items[0]` as the plan would make the next add-on sync
 * delete the real plan line. A plan billed
 * at a price outside the map (negotiated, or retired from it) is the first item
 * that is not a known bundle.
 */
export function splitStripeItems<T extends { price?: { id?: string } | null }>(
  items: readonly T[],
  priceMap: StripePriceMap,
): { planItem: T | undefined; otherItems: T[] } {
  const { plans, bundles } = getBillingConfig();
  const skuIdOf = (item: T) => skuOfStripePrice(priceMap, item.price?.id)?.skuId;
  const planItem = items.find((it) => plans.some((p) => p.id === skuIdOf(it)))
    ?? items.find((it) => !bundles.some((b) => b.id === skuIdOf(it)))
    ?? items[0];
  return { planItem, otherItems: items.filter((it) => it !== planItem) };
}
