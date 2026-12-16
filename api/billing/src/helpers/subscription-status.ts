// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { MANAGEABLE_SUBSCRIPTION_STATUSES } from '../models/subscription-vocabulary.js';
import { Subscription } from '../models/subscription.js';
import type { SubscriptionDocument } from '../models/subscription.js';

export {
  ENTITLED_SUBSCRIPTION_STATUSES,
  MANAGEABLE_SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUS_CATALOG,
  TERMINAL_SUBSCRIPTION_STATUSES,
  isEntitledStatus,
  isManageableStatus,
} from '../models/subscription-vocabulary.js';

/** The org's current manageable subscription, if any. */
export async function loadManageableSubscription(orgId: string): Promise<SubscriptionDocument | null> {
  return Subscription.findOne({ orgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] } });
}

/**
 * Has this subscription already LOST its entitlements because the dunning grace
 * period lapsed?
 *
 * `past_due` is manageable and, for most of its life, still entitled — that is
 * the whole point of a grace window. Once `expireGracePeriods` runs, though, the
 * org has been synced down to `developer` with no add-ons, and the row is
 * stamped `metadata.gracePeriodDowngradedAt`. The STATUS does not change (it
 * stays `past_due` until the customer pays or cancels), so status alone cannot
 * tell the two halves of `past_due` apart — this marker is the only signal.
 *
 * Anything that re-pushes entitlements must consult this, or it hands the paid
 * tier back to an account that stopped paying. `handlePaymentSucceeded` clears
 * the marker on recovery, so this reverts to false the moment they pay.
 */
export function isGraceDowngraded(subscription: { metadata?: Record<string, unknown> | null }): boolean {
  return !!subscription.metadata?.gracePeriodDowngradedAt;
}
