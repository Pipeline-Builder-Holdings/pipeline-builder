// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Retention purge for ops-center-owned soft-deleted tables (dashboards + alert
 * destinations/rules). These services are hand-rolled drizzle (not CrudService),
 * so they can't ride the api services' `CrudService.purgeExpired`; this module
 * provides an equivalent, wired through the SAME leader-locked, sysadmin-scoped
 * `createSoftDeletePurgeScheduler` the api services use.
 *
 * Their `delete()` stamps `purge_after` (see each service); this sweep hard-
 * deletes tombstones once it has passed. `dashboard_panels` rows cascade via ON
 * DELETE CASCADE, so no dependent teardown is needed. Opt out with
 * SOFT_DELETE_PURGE_ENABLED=false.
 */

import { SYSTEM_ACTOR_ID, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import { schema, withTenantTx, createSoftDeletePurgeScheduler, type PurgeableEntity } from '@pipeline-builder/pipeline-data';
import { and, inArray, sql } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm/column';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { CustomSweepDefinition } from './background-sweeps.js';
import { recordAuditEvent, type AuditAction } from '../helpers/audit.js';

/** Hard-delete up to `limit` expired tombstones from one table
 *  (`deletedAt IS NOT NULL AND purge_after < now`). Mirrors
 *  CrudService.purgeExpired. Runs in the caller's tenant scope — the scheduler's
 *  `runSoftDeletePurge` establishes a sysadmin scope so it spans all orgs.
 *
 *  Each hard delete is audited (`audited.action`, system actor) by id against its org,
 *  AFTER the transaction commits — the retention purge is the one deletion no
 *  person performs, so without this the row simply stops existing. */
async function purgeExpiredTombstones(
  table: PgTable,
  cols: { id: AnyColumn; orgId: AnyColumn; deletedAt: AnyColumn; purgeAfter: AnyColumn },
  audited: { action: AuditAction; targetType: string },
  now: Date,
  limit: number,
): Promise<number> {
  const doomed = await withTenantTx(async (tx) => {
    const expired = [sql`${cols.deletedAt} IS NOT NULL`, sql`${cols.purgeAfter} < ${now}`];
    const rows = await tx
      .select({ id: cols.id as never })
      .from(table)
      .where(and(...expired))
      .limit(limit)
      .then((r) => (r as Array<{ id: unknown }>).map((d) => String(d.id)));
    if (rows.length === 0) return [];
    // The DELETE re-states the tombstone conditions: a restore that commits
    // between the SELECT and here leaves a LIVE row, which must survive. Only
    // the rows actually destroyed come back, so only they are audited.
    const deleted = await tx
      .delete(table)
      .where(and(inArray(cols.id, rows), ...expired))
      .returning({ id: cols.id as never, orgId: cols.orgId as never });
    return (deleted as Array<{ id: unknown; orgId?: unknown }>)
      .map((d) => ({ id: String(d.id), orgId: d.orgId == null ? undefined : String(d.orgId) }));
  });
  for (const row of doomed) {
    recordAuditEvent({
      action: audited.action,
      actorId: SYSTEM_ACTOR_ID,
      orgId: SYSTEM_ORG_ID,
      ...(row.orgId ? { affectedOrgId: row.orgId } : {}),
      targetType: audited.targetType,
      targetId: row.id,
      outcome: 'success',
      details: { reason: 'retention-purge' },
    });
  }
  return doomed.length;
}

/** Fallback batch when the shared scheduler passes none (it passes its configured batch size). */
const DEFAULT_PURGE_BATCH = 500;

type PurgeTable = typeof schema.dashboard | typeof schema.orgAlertDestination | typeof schema.orgAlertRule;

/** Every ops-center soft-delete table the sweep finalizes, with how its purge is audited. */
const PURGEABLE: Array<{ name: string; table: PurgeTable; action: AuditAction; targetType: string }> = [
  { name: 'dashboard', table: schema.dashboard, action: 'dashboard.purge', targetType: 'dashboard' },
  { name: 'org_alert_destination', table: schema.orgAlertDestination, action: 'alert.destination.purge', targetType: 'alert-destination' },
  { name: 'org_alert_rule', table: schema.orgAlertRule, action: 'alert.rule.purge', targetType: 'alert-rule' },
];

const ENTITIES: PurgeableEntity[] = PURGEABLE.map(({ name, table, action, targetType }) => ({
  name,
  purgeExpired: (now, limit = DEFAULT_PURGE_BATCH) => purgeExpiredTombstones(
    table as PgTable,
    { id: table.id, orgId: table.orgId, deletedAt: table.deletedAt, purgeAfter: table.purgeAfter },
    { action, targetType }, now, limit,
  ),
}));

/** The retention purge as a background sweep; disabled (no scheduler) when
 *  SOFT_DELETE_PURGE_ENABLED=false. Leader-locked inside the shared scheduler. */
export const softDeletePurgeSweep: CustomSweepDefinition = {
  name: 'soft-delete-purge',
  create: () => createSoftDeletePurgeScheduler({ service: 'ops-center', entities: ENTITIES }),
};
