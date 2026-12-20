// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import type { SecurityReportStore, StoredSecurityReport } from '../../src/services/security-report-store.js';

/** An in-memory store, for tests. */
export function memorySecurityReportStore(): SecurityReportStore & { rows: StoredSecurityReport[] } {
  const rows: StoredSecurityReport[] = [];
  return {
    rows,
    async put(input) {
      const i = rows.findIndex((r) => r.pipelineId === input.pipelineId && r.tool === input.tool && r.stage === input.stage);
      const row: StoredSecurityReport = { ...input, id: i >= 0 ? rows[i]!.id : randomUUID(), createdAt: new Date() };
      if (i >= 0) rows.splice(i, 1);
      rows.unshift(row);
      return row;
    },
    async latest(orgId, pipelineIds) {
      return rows.filter((r) => r.orgId === orgId && pipelineIds.includes(r.pipelineId));
    },
    async latestSummaries(orgId, pipelineIds) {
      return rows
        .filter((r) => r.orgId === orgId && pipelineIds.includes(r.pipelineId))
        .map(({ findings: _findings, ...summary }) => summary);
    },
    async remove(orgId, pipelineId, tool, stage) {
      const i = rows.findIndex((r) => r.orgId === orgId && r.pipelineId === pipelineId && r.tool === tool && r.stage === stage);
      if (i < 0) return null;
      const [{ findings: _findings, ...summary }] = rows.splice(i, 1) as [StoredSecurityReport];
      return summary;
    },
  };
}
