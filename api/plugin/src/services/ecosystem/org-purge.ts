// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin service's org-purge leg for the instance-wide ecosystem, which
 * `ORG_DATA_OWNERSHIP` does not cover (publishers, listings and reviews carry no
 * `org_id` and outlive the org):
 *
 *  - the org's PUBLISHER is suspended (`suspend_reason = 'owner_org_deleted'`)
 *    rather than left pointing at an org that no longer exists. Nobody could
 *    manage, yank, transfer or answer advisories for its listings, yet they
 *    stayed public and installable: abandoned plugins with no owner to patch
 *    CVEs. Suspended, they leave the directory and resolution (the
 *    `public_listings` view and plugin-resolution refuse a suspended
 *    publisher), drop out of maintenance, and a sysadmin can hand them on
 *    through the existing claim / transfer flow. Its images are re-signed at
 *    the lowest trust, as for a moderator's suspension;
 *  - every notification queued for the org is deleted: there is nobody left to
 *    deliver it to, and its payload names the org's recipients.
 *
 * Idempotent: a redelivered leg finds the publisher already suspended and the
 * queue already empty, and reports zero.
 */

import { SYSTEM_ACTOR_ID } from '@pipeline-builder/api-core';
import { schema } from '@pipeline-builder/pipeline-data';
import { eq } from 'drizzle-orm';

import { enqueueResign, kickResignJobs, REVOKE_GRACE } from './resign.js';
import { atomically, elevated, publishers } from './store.js';

/** `publishers.suspend_reason` for a publisher whose owning org was purged. */
const OWNER_ORG_DELETED = 'owner_org_deleted';

/** Counts for the purge audit / ack, keyed like the table counts beside them. */
export interface OrgEcosystemPurgeCounts {
  /** 1 when the org's publisher was suspended by this call, else 0. */
  publishers_suspended: number;
  /** Notification-queue rows addressed to the org that were deleted. */
  ecosystem_notification_queue: number;
}

/** Release `orgId`'s ecosystem footprint (see the module note). */
export async function purgeOrgEcosystemFootprint(orgId: string, now: Date = new Date()): Promise<OrgEcosystemPurgeCounts> {
  const id = orgId.toLowerCase();
  let suspended = 0;
  const p = await publishers.byOrg(id);
  if (p && !p.suspendedAt) {
    // One transaction: the suspension never lands without its re-sign job.
    await atomically(async () => {
      await publishers.update(p.id, { suspendedAt: now, suspendReason: OWNER_ORG_DELETED });
      await enqueueResign('publisher', p.id, 'suspend', SYSTEM_ACTOR_ID, REVOKE_GRACE);
    });
    kickResignJobs();
    suspended = 1;
  }
  const q = schema.ecosystemNotificationQueue;
  const dropped = await elevated(async (tx) => (await tx.delete(q).where(eq(q.recipientOrgId, id)).returning({ id: q.id })).length);
  return { publishers_suspended: suspended, ecosystem_notification_queue: dropped };
}
