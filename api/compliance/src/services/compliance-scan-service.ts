// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ComplianceScanStatus, ComplianceScanTarget, ComplianceScanTrigger } from '@pipeline-builder/api-core';
import { buildComplianceScanConditions, schema, withTenantTx } from '@pipeline-builder/pipeline-data';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { paginatedList } from './paginated-list.js';
import { queueScanInTx } from './scan-queue.js';

export interface ComplianceScanFilter {
  target?: ComplianceScanTarget;
  status?: ComplianceScanStatus;
  triggeredBy?: ComplianceScanTrigger;
}

type ScanRow = typeof schema.complianceScan.$inferSelect;

class ComplianceScanService {
  /** Paginated list of scans for an org. */
  async list(filter: ComplianceScanFilter, orgId: string, limit: number, offset: number) {
    const conditions = buildComplianceScanConditions(filter, orgId);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const { rows, total } = await paginatedList(
      schema.complianceScan,
      whereClause,
      desc(schema.complianceScan.createdAt),
      limit,
      offset,
    );
    return { scans: rows, total };
  }

  /** Single scan by id, scoped to org. Returns null on miss. */
  async findById(id: string, orgId: string) {
    const [scan] = await withTenantTx(async (tx) => tx
      .select()
      .from(schema.complianceScan)
      .where(and(
        eq(schema.complianceScan.id, id),
        eq(schema.complianceScan.orgId, orgId),
      )));
    return scan ?? null;
  }

  /**
   * Queue a manual (or dry-run) scan. A scan always evaluates every `target`
   * entity of the row's own `orgId`. When a scan of the same target and kind is
   * already pending or running, that scan is returned (`created: false`)
   * instead of queuing a duplicate.
   */
  async create(
    orgId: string,
    userId: string,
    target: ComplianceScanTarget,
    isDryRun: boolean,
  ): Promise<{ scan: ScanRow; created: boolean }> {
    const triggeredBy: ComplianceScanTrigger = isDryRun ? 'rule-dry-run' : 'manual';
    return withTenantTx((tx) => queueScanInTx(tx, { orgId, target, triggeredBy, userId }));
  }

  /**
   * Cancel a queued (pending) or running scan. Returns the updated row, or null
   * if not found / already finished. A cancelled pending scan is never claimed:
   * the executor's claim matches `status = 'pending'` only.
   */
  async cancel(id: string, orgId: string, userId: string) {
    const [updated] = await withTenantTx(async (tx) => tx
      .update(schema.complianceScan)
      .set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: userId })
      .where(and(
        eq(schema.complianceScan.id, id),
        eq(schema.complianceScan.orgId, orgId),
        inArray(schema.complianceScan.status, ['pending', 'running']),
      ))
      .returning());
    return updated ?? null;
  }
}

export const complianceScanService = new ComplianceScanService();
