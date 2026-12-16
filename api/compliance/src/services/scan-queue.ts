// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ComplianceScanTarget, ComplianceScanTrigger } from '@pipeline-builder/api-core';
import { schema, type CrudTx } from '@pipeline-builder/pipeline-data';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

type ScanRow = typeof schema.complianceScan.$inferSelect;

/**
 * Queue a pending scan on `tx` unless one of the same org, target and kind (dry
 * run or real) is already pending or running, in which case that scan is
 * returned with `created: false`.
 *
 * A RULE-CHANGE scan folds into a pending scan only. A running scan loaded its
 * rules when it reached the target, before this change, so folding into it would
 * leave the change unevaluated until some later scan happened to run — a new
 * blocking rule could sit unscanned for a whole schedule interval. The scheduler runs
 * pending scans one after another, so the queued one starts once the running one
 * ends.
 *
 * Every path that queues a scan (rule change, schedule, manual) goes through
 * here. A per-(org, target) advisory lock serializes the check and the insert,
 * so two concurrent callers under READ COMMITTED can't both see "none in
 * flight" and queue duplicate full-org scans.
 */
export async function queueScanInTx(
  tx: CrudTx,
  input: { orgId: string; target: ComplianceScanTarget; triggeredBy: ComplianceScanTrigger; userId: string },
): Promise<{ scan: ScanRow; created: boolean }> {
  const { orgId, target, triggeredBy, userId } = input;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`compliance-scan:${orgId.toLowerCase()}:${target}`}))`);
  const sameKind = triggeredBy === 'rule-dry-run'
    ? eq(schema.complianceScan.triggeredBy, 'rule-dry-run')
    : ne(schema.complianceScan.triggeredBy, 'rule-dry-run');
  const [inFlight] = await tx.select()
    .from(schema.complianceScan)
    .where(and(
      eq(schema.complianceScan.orgId, orgId),
      eq(schema.complianceScan.target, target),
      inArray(schema.complianceScan.status, triggeredBy === 'rule-change' ? ['pending'] : ['pending', 'running']),
      sameKind,
    ))
    .limit(1);
  if (inFlight) return { scan: inFlight, created: false };
  const [scan] = await tx.insert(schema.complianceScan)
    .values({ orgId, target, status: 'pending', triggeredBy, userId })
    .returning();
  return { scan: scan!, created: true };
}
