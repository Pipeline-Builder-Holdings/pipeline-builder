// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Usage & billing → Storage & cleanup stub data: 4 GB used of 10 GB with
 * 1.5 GB reclaimable, one team, a tidy result, deleted items in three kinds
 * (one source unavailable), attachments, toolchain releases and a registry GC
 * history. `stubStorageCleanup(api, now)` registers every summary the overview
 * reads; dates are relative to `now`, so a countdown reads the same each run.
 */

import { ok, type Backend } from '../backend';

const GB = 1024 ** 3;
const DAY = 86_400_000;

export function stubStorageCleanup(api: Backend, now: Date = new Date()): void {
  const at = (days: number) => new Date(now.getTime() + days * DAY).toISOString();

  api.on('GET /api/quota/storage/breakdown', ok({
    orgId: 'org-1', used: 4 * GB, limit: 10 * GB, own: 3 * GB,
    teams: [{ orgId: 'team-1', name: 'Payments', slug: 'payments', bytes: GB }],
    truncated: false,
  }));
  api.on('GET /api/plugins/storage', ok({
    orgId: 'org-1', bytes: 4 * GB, reclaimableBytes: 1.5 * GB, incomplete: false, computedAt: now.getTime(),
    usedLabel: '4.0 GB', reclaimableLabel: '1.5 GB',
    candidates: [
      { repo: 'org-1/node-build', tag: '1.0.0', pluginName: 'node-build', version: '1.0.0', totalBytes: GB, marginalBytes: GB, marginalLabel: '1.0 GB', eligible: true, reason: null, blockedBy: [] },
      { repo: 'org-1/node-build', tag: '1.1.0', pluginName: 'node-build', version: '1.1.0', totalBytes: 0.5 * GB, marginalBytes: 0.5 * GB, marginalLabel: '512 MB', eligible: true, reason: null, blockedBy: [] },
    ],
  }));
  api.on('GET /api/plugins/tidy/summary', ok({
    settings: { autoTidy: 'notify', staleAfterDays: 90, neverTidy: [], lastDigestAt: null },
    operatorEnabled: true,
    last: { source: 'run', generatedAt: at(-1), mode: 'notify', staleVersions: 6, retiring: 2, bytesFreed: null, measured: false },
    canEdit: true,
  }));
  api.on('GET /api/organization/deleted-summary', ok({
    retentionDays: 30,
    resources: [
      { resource: 'pipeline', status: 'ok', count: 2, capped: false, soonestPurgeAt: at(5.5) },
      { resource: 'plugin', status: 'ok', count: 1, capped: false, soonestPurgeAt: at(20.5) },
      { resource: 'template', status: 'ok', count: 0, capped: false, soonestPurgeAt: null },
      { resource: 'message', status: 'unavailable', count: 0, capped: false, soonestPurgeAt: null },
    ],
  }));
  api.on('GET /api/messages/attachments/usage', ok({ count: 12, bytes: 48 * 1024 ** 2, deleted: { count: 3, bytes: 6 * 1024 ** 2 } }));
  // The stub owner has no `stakeholder_reports` feature: the reporting service refuses.
  api.on('GET /api/reports/stakeholder/usage', { status: 403, json: { success: false, message: 'Feature not enabled' } });
  api.on('GET /api/plugins/toolchain/cleanup', ok({ candidates: [{ releaseVersion: '6.0.0', createdAt: at(-120) }, { releaseVersion: '6.1.0', createdAt: at(-90) }] }));
  const run = {
    id: 'gc-1', trigger: 'scheduled', prefix: '', dryRun: false, maxAgeDays: 90, startedAt: at(-1), finishedAt: at(-1),
    by: { id: 'scheduler' }, reposScanned: 40, candidates: 7, manifestsDeleted: 7, companionsDeleted: 2, bytesFreed: null, outcome: 'success',
  };
  api.on('GET /api/admin/gc/status', ok({
    scheduler: { enabled: true, intervalHours: 24, maxAgeDays: 90 },
    protectedTags: ['latest'],
    lastRun: run,
    lastPreview: { ...run, id: 'gc-2', trigger: 'manual', dryRun: true, prefix: 'org-1/', candidates: 3, manifestsDeleted: 0, companionsDeleted: 0, by: { id: 'u-sys', email: 'root@example.test' } },
    runs: [run],
  }));
}
