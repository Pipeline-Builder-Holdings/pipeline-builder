// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { incCounter } from '@pipeline-builder/api-server';
import { WEBHOOK_SOURCES } from '../models/webhook-dedupe.js';

/**
 * Create the alerted compensation-failure series at 0. Each counter is otherwise
 * created by its first failure, and `increase()` cannot see a series' FIRST sample
 * as an increase — so a replica's first (usually only: these are rare) failed
 * release/reversal/undo would never fire its alert. Called once at boot.
 *
 * Alerts: BillingCampaignBudgetReleaseFailed, BillingCreditReversalFailed,
 * BillingDiscountReservationReleaseFailed, BillingMarketplacePeriodClaimUndoFailed,
 * BillingWebhookClaimReleaseFailing.
 */
export function seedBillingFailureMetrics(): void {
  for (const name of [
    'billing_campaign_budget_release_failed_total',
    'billing_credit_reversal_failed_total',
    'billing_discount_reservation_release_failed_total',
    'billing_marketplace_period_claim_undo_failed_total',
  ]) incCounter(name, {}, 0);
  for (const provider of WEBHOOK_SOURCES) incCounter('billing_webhook_claim_release_failed_total', { provider }, 0);
}
