// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The read-only summaries behind the Storage & cleanup overview
 * (`/dashboard/usage?tab=storage`). Each mirrors one owning service's answer;
 * none of them deletes anything — the overview links to the tool that does.
 */

/** `GET /api/quota/storage/breakdown` (quota, `quotas:read`). */
export interface StorageBreakdown {
  orgId: string;
  /** The figure the cap is enforced on (the pool total for a pooled org); null = unmeasured. */
  used: number | null;
  /** Bytes; -1 = unlimited. */
  limit: number;
  /** The org's own namespace; null = unmeasured. */
  own: number | null;
  /** The org's descendant teams, bytes descending (unmeasured last). Empty for a flat org or a leaf team. */
  teams: Array<{ orgId: string; name: string; slug?: string; bytes: number | null }>;
  /** More teams exist than were read (over 200). */
  truncated: boolean;
}

/** The resources `GET /api/organization/deleted-summary` can report, in its order. */
export type DeletedResource =
  | 'pipeline' | 'template' | 'plugin' | 'compliance-rule' | 'compliance-policy'
  | 'message' | 'dashboard' | 'alert-rule' | 'alert-destination' | 'team';

/** One resource's restorable tombstones. */
interface DeletedResourceSummary {
  resource: DeletedResource;
  /** `unavailable`: the owning service did not answer in time (count is then 0). */
  status: 'ok' | 'unavailable';
  count: number;
  /** More than `count` exist (the summary stops counting at 500). */
  capped: boolean;
  /** When the first of them is permanently deleted (ISO), or null. */
  soonestPurgeAt: string | null;
}

/** `GET /api/organization/deleted-summary` (platform; each resource behind its own read permission). */
export interface DeletedSummary {
  /** `SOFT_DELETE_RETENTION_DAYS`. */
  retentionDays: number;
  /** Only the resources this viewer may read. */
  resources: DeletedResourceSummary[];
}

/** How a registry GC run ended. */
type GcRunOutcome = 'success' | 'partial' | 'failed' | 'aborted';

/** One recorded registry GC run (image-registry `gc-history`). */
interface GcRunRecord {
  id: string;
  trigger: 'manual' | 'scheduled';
  /** The namespace (`org-acme/`), or `org-*` for a scheduled sweep. */
  prefix: string;
  dryRun: boolean;
  maxAgeDays: number;
  startedAt: string;
  finishedAt: string;
  by: { id: string; email?: string };
  reposScanned: number;
  candidates: number;
  manifestsDeleted: number;
  companionsDeleted: number;
  /** Drop in the storage rollup; null for dry runs, sweeps and unmeasured runs. */
  bytesFreed: number | null;
  outcome: GcRunOutcome;
  error?: string;
}

/** `GET /api/admin/gc/status` (image-registry, `registry:purge` + aal2 — like GC itself). */
export interface RegistryGcStatus {
  scheduler: { enabled: boolean; intervalHours: number; maxAgeDays: number };
  protectedTags: string[];
  /** The newest real (non-dry) run. */
  lastRun: GcRunRecord | null;
  /** The newest dry run: its `candidates` are the images past retention then. */
  lastPreview: GcRunRecord | null;
  runs: GcRunRecord[];
}

/** `GET /api/messages/attachments/usage` (message, `messages:read`; this viewer's view). */
export interface MessageAttachmentUsage {
  count: number;
  bytes: number;
  /** Files on soft-deleted messages, freed when those are purged. */
  deleted: { count: number; bytes: number };
}

/** `GET /api/reports/stakeholder/usage` (reporting, `reports:read` + `stakeholder_reports`). */
export interface StakeholderReportUsage {
  definitions: number;
  runs: number;
  snapshotBytes: number;
  activeShareLinks: number;
  oldestRunAt: string | null;
}
