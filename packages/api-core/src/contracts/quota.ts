// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Internal endpoints SERVED BY quota.
 *
 *  - usage profile: the POOLED per-dimension usage picture billing's
 *    expansion-offers profile is built from, with both consent switches;
 *  - offers opt-out: an offer email's one-click unsubscribe, verified by
 *    billing, switches the account's offers off;
 *  - org purge: platform's cascade outbox drops a deleted org's quota
 *    document (its enforcement record).
 */

import { z } from 'zod';
import { CASCADE_LEG_AUTH, CascadeOrgParams, OrgPurgeResponse } from './cascade.js';
import { defineInternalEndpoint } from './define.js';

/** One quota dimension as the profile read returns it. */
const ProfileDimension = z.object({
  used: z.number(),
  limit: z.number(),
  /** Null for an unlimited cap (there is no ratio). */
  ratio: z.number().nullable(),
  projected: z.number().nullable(),
  /** ISO timestamp. */
  resetAt: z.string().nullable(),
  periodDays: z.number().nullable(),
});

export const QUOTA_INTERNAL = {
  /**
   * `{ profile }` — the org's pooled usage, keyed by quota type, plus the
   * account root and its two opt-out consent switches.
   */
  usageProfile: defineInternalEndpoint({
    id: 'quota.usageProfile',
    service: 'quota',
    method: 'GET',
    path: '/quotas/internal/:orgId/profile',
    callers: ['billing'],
    auth: 'Service token from billing, which must ALSO pass `authorizeOrg()` for the path org '
      + '(billing mints a token scoped to the account it evaluates and sends `x-org-id`).',
    params: z.object({ orgId: z.string().min(1) }),
    response: z.object({
      profile: z.object({
        orgId: z.string(),
        tier: z.string(),
        rootOrgId: z.string(),
        noticesEnabled: z.boolean(),
        offersEnabled: z.boolean(),
        dimensions: z.record(z.string(), ProfileDimension),
      }),
    }),
  }),
  /**
   * Turn expansion offers OFF for an account: the one-click unsubscribe in an
   * offer email (RFC 8058), verified by billing, lands here. Writes the same
   * `offersEnabled` the settings card's `PUT /quotas/:orgId/notice-settings`
   * writes, on the account root, audited `quota.notice_settings.update`.
   * Idempotent: 200 `{ offersEnabled: false }`.
   */
  offersOptOut: defineInternalEndpoint({
    id: 'quota.offersOptOut',
    service: 'quota',
    method: 'POST',
    path: '/quotas/internal/:orgId/offers-opt-out',
    callers: ['billing'],
    auth: 'Service token from billing, scoped to the path org (the account root the offer was sent to).',
    params: z.object({ orgId: z.string().min(1) }),
    response: z.object({ offersEnabled: z.literal(false) }),
  }),
  /**
   * Idempotent: 200 `{ orgId, tables }` with per-collection removal counts
   * (`usageEvents`, `usageBuckets`, `quotaNotices`, `quotaNoticeSettings`,
   * `organizations`) — all zero for an already-purged org. The quota document
   * goes LAST, so a failure part-way (a 500) leaves the org recognisably
   * present and the leg's retry finishes the job.
   */
  purgeOrg: defineInternalEndpoint({
    id: 'quota.purgeOrg',
    service: 'quota',
    method: 'POST',
    path: '/quotas/internal/orgs/:orgId/purge',
    callers: ['platform'],
    auth: CASCADE_LEG_AUTH,
    params: CascadeOrgParams,
    response: OrgPurgeResponse,
  }),
} as const;
