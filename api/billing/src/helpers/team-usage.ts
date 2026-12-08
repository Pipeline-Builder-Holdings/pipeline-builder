// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Per-team usage breakdown (feature `team_usage_analytics`, Enterprise-included).
 *
 * For each org in the account's subtree, reports that org's OWN current-period
 * usage across every quota dimension + its own active members. USAGE ONLY — limits pool at the
 * root, so per-team caps/percentages would mislead; this surfaces consumption,
 * not caps. It's a point-in-time snapshot (quota counters reset per period), not
 * a trend. See docs/billing-bundles.md.
 *
 * Reads the internal `GET /quotas/:orgId/own-usage` — each org's OWN counters,
 * with NO pooling. NOT `GET /quotas/:orgId`: that read pools every member of an
 * org → team pool (the root's cap against the whole subtree's usage), so using
 * it here printed the account total on every team row. Members likewise come
 * from the org's own roster count, not `seat-usage`, which pools at the root.
 * Fan-out is two reads per org.
 */

import { createLogger } from '@pipeline-builder/api-core';
import { billingServiceAuth } from './billing-helpers.js';
import { fetchOwnMemberCount, fetchOwnQuotaSnapshot } from './downstream-client.js';

const logger = createLogger('team-usage');

export interface TeamUsageRow {
  orgId: string;
  name?: string;
  /** The org's OWN active member count (not the account pool). `null` when the read failed. */
  seats: number | null;
  /** Per quota-type CURRENT usage (that org's own). `null` where the read failed. */
  usage: Record<string, number | null>;
}

/**
 * Assemble each org's own current-period usage (all quota types + members).
 * Fail-soft per org — a store hiccup yields nulls, never an exception, so one
 * unreadable team can't blank the whole table.
 */
export async function getTeamUsage(orgIds: string[]): Promise<TeamUsageRow[]> {
  return Promise.all(orgIds.map(async (id) => {
    const auth = billingServiceAuth(id);
    const [snapshot, members] = await Promise.all([
      fetchOwnQuotaSnapshot(id, auth),
      fetchOwnMemberCount(id, auth),
    ]);
    const usage: Record<string, number | null> = {};
    if (snapshot?.quotas) {
      for (const [type, summary] of Object.entries(snapshot.quotas)) usage[type] = summary?.used ?? null;
    }
    if (!snapshot) logger.debug('Team usage snapshot unavailable', { orgId: id });
    return { orgId: id, name: snapshot?.name, seats: members, usage };
  }));
}
