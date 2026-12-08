// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Promotion backfill cron (v1.1). Periodically re-scans the eligible base for
 * every active LIFECYCLE-triggered promotion and grants any org that qualifies
 * but hasn't been granted yet — catching grants a transient failure dropped or a campaign that
 * was activated after the org's signup/upgrade event already fired.
 *
 * Idempotent by construction: `batchEvaluatePromotion` grants through the same
 * atomic per-org dedupe guard as the live triggers, so a re-run never double-grants.
 * Leader-locked (single pod runs a cycle) and wrapped in a sysadmin tenant scope
 * like the other multi-org billing crons. No-op unless BILLING_PROMOTIONS_ENABLED.
 */

import { createLogger, createScheduler, errorMessage, type Scheduler, leaderLockKey, DEFAULT_LEADER_LOCK_TTL_MS } from '@pipeline-builder/api-core';
import { runWithTenantContext } from '@pipeline-builder/pipeline-data';
import { config } from '../config.js';
import { batchEvaluatePromotion, reconcilePromotionSpend } from './promotion-engine.js';
import { Promotion, type PromotionEvent } from '../models/promotion.js';

const logger = createLogger('promotion-backfill');
const LOCK_TTL_MS = DEFAULT_LEADER_LOCK_TTL_MS;

/**
 * The triggers a backfill catches up: the LIFECYCLE events a grant can be
 * dropped from. A `manual` promotion is admin-targeted (the grant endpoint, or
 * an explicit activate) and a `referral` one is granted only on a qualified
 * referral — backfilling either would hand it to the whole eligible base.
 */
const BACKFILLED_EVENTS: ReadonlySet<PromotionEvent> = new Set(['subscription_created', 'plan_change']);

async function runBackfillCycle(): Promise<void> {
  const promos = await Promotion.find({ isActive: true });
  for (const promo of promos) {
    try {
      // Heal the advisory spend cache from the ledger first (a reservation whose
      // grant never committed over-counts it until healed), then catch up
      // missed/late grants.
      await reconcilePromotionSpend(promo);
      if (!BACKFILLED_EVENTS.has(promo.trigger?.event)) continue;
      const res = await batchEvaluatePromotion(promo);
      if (res.granted > 0) logger.info('Promotion backfill granted', { promotionId: promo._id, ...res });
    } catch (err) {
      logger.error('Promotion backfill cycle errored (fail-soft)', {
        promotionId: promo._id, error: errorMessage(err),
      });
    }
  }
}

const scheduler: Scheduler = createScheduler({
  name: 'promotion-backfill',
  intervalMs: config.promotions.backfillIntervalMs,
  run: async () => { await runWithTenantContext({ isSuperAdmin: true }, runBackfillCycle); },
  lock: { key: leaderLockKey('billing', 'promotion-backfill'), ttlMs: LOCK_TTL_MS },
});

/** Start the backfill cron — a no-op unless promotions are enabled. Safe to call twice. */
export function startPromotionBackfill(): void {
  if (!config.promotions.enabled) {
    logger.debug('Promotions disabled — backfill scheduler not started');
    return;
  }
  logger.info('Starting promotion backfill cron', { intervalMs: config.promotions.backfillIntervalMs });
  scheduler.start();
}

/** Stop the backfill cron (graceful shutdown). Safe to call when never started. */
export function stopPromotionBackfill(): void { scheduler.stop(); }
