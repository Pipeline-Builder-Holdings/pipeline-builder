// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Storage & cleanup overview (`/dashboard/usage?tab=storage`): which cards a
 * viewer gets, where each one links, and the small arithmetic they show.
 *
 * The overview SUMMARIZES and LINKS. It never deletes: every figure on it comes
 * from a read-only summary, and every action opens the existing tool (Tidy,
 * Storage reclaim, Recently deleted, the registry's GC, the Toolchain console's
 * Cleanup), which keeps its own preview, in-use checks, step-up and undo.
 *
 * Kept free of component imports so links and tests can use it directly.
 */
import type { Permission } from '@pipeline-builder/api-core/permissions';
import type { DeletedResource } from '@/types/storage-cleanup';
import { PLUGIN_TIDY_ANCHOR, orgSettingsHref } from './org-settings-sections';
import { USAGE_PATH } from './tabbed-pages';

/** The overview itself. */
export const STORAGE_CLEANUP_HREF = `${USAGE_PATH}?tab=storage`;

/** The cards, in page order. */
export type CleanupCardId =
  | 'usage' | 'teams' | 'plugin-versions' | 'deleted' | 'attachments' | 'reports'
  | 'toolchain' | 'registry-gc';

/** What the gate knows about the viewer. */
export interface CleanupViewer {
  /** The raw READ check (`hasPermission`), which a read-only session still passes. */
  hasPermission: (permission: Permission) => boolean;
  /** The active org is the system (platform) org. */
  isSystemOrg: boolean;
  /** An admin of the active org (or a superadmin): the per-team breakdown is theirs. */
  isOrgAdmin: boolean;
}

/**
 * Each card behind the SAME permission as the tool it summarizes (and its
 * summary endpoint), so the overview never shows a card its read would refuse.
 *
 * `deleted` has no single gate: its endpoint lists only the resources the
 * viewer may read (each under that resource's own read permission), and the
 * card hides itself when that list is empty.
 */
const CARD_GATES: ReadonlyArray<{ id: CleanupCardId; visible: (v: CleanupViewer) => boolean }> = [
  { id: 'usage', visible: (v) => v.hasPermission('quotas:read') },
  // A parent org's admins; renders only when the org has teams (the breakdown says so).
  { id: 'teams', visible: (v) => v.isOrgAdmin && v.hasPermission('quotas:read') },
  { id: 'plugin-versions', visible: (v) => v.hasPermission('plugins:read') },
  { id: 'deleted', visible: () => true },
  { id: 'attachments', visible: (v) => v.hasPermission('messages:read') },
  // The stakeholder_reports add-on is a plan gate the server answers 403 for; the card hides then.
  { id: 'reports', visible: (v) => v.hasPermission('reports:read') },
  // The Toolchain console's Cleanup: system org + `toolchain:operate`.
  { id: 'toolchain', visible: (v) => v.isSystemOrg && v.hasPermission('toolchain:operate') },
  // Registry GC status: gated like the GC itself (`registry:purge`, superadmin-only).
  { id: 'registry-gc', visible: (v) => v.hasPermission('registry:purge') },
];

export function visibleCleanupCards(viewer: CleanupViewer): CleanupCardId[] {
  return CARD_GATES.filter((c) => c.visible(viewer)).map((c) => c.id);
}

/** Where each card's tool lives — the tab and section that render it. */
export const CLEANUP_LINKS = {
  /** Org settings → Pipelines → Plugin tidying: the dry-run preview and the auto-tidy setting. */
  tidy: orgSettingsHref('pipelines', PLUGIN_TIDY_ANCHOR),
  /** Usage → Quotas → "Storage you can free": per-version retire with in-use checks. */
  storageReclaim: `${USAGE_PATH}?tab=quotas#storage-reclaim`,
  toolchainCleanup: '/dashboard/toolchain?tab=cleanup',
  /** The registry page, with its manual GC dialog open (dry run first). */
  registryGc: '/dashboard/registry?tool=gc',
  attachments: '/dashboard/inbox?tab=messages',
  reports: '/dashboard/reports?tab=stakeholder',
  teams: '/dashboard/members?tab=teams',
  /** The audit log, narrowed to the cleanup quick filter. */
  audit: '/dashboard/audit?group=cleanup',
} as const;

/** Each deleted resource's label and its own Recently deleted view. */
export const DELETED_RESOURCE_LINKS: Readonly<Record<DeletedResource, { label: string; href: string }>> = {
  pipeline: { label: 'Pipelines', href: '/dashboard/pipelines?view=deleted' },
  template: { label: 'Templates', href: '/dashboard/templates?view=deleted' },
  plugin: { label: 'Plugins', href: '/dashboard/plugins?tab=mine&view=deleted' },
  'compliance-rule': { label: 'Compliance rules', href: '/dashboard/compliance?view=rules' },
  'compliance-policy': { label: 'Compliance policies', href: '/dashboard/compliance?view=policies' },
  message: { label: 'Messages', href: '/dashboard/inbox?tab=messages' },
  dashboard: { label: 'Dashboards', href: '/dashboard/observability' },
  'alert-rule': { label: 'Alert rules', href: '/dashboard/observability/alert-rules' },
  'alert-destination': { label: 'Alert destinations', href: '/dashboard/observability/alert-destinations' },
  team: { label: 'Teams', href: '/dashboard/members?tab=teams' },
};

const DAY_MS = 86_400_000;

/** Whole days from `now` until `iso`, rounded up and never below 0; null for a bad date. */
export function daysUntil(iso: string, now: number = Date.now()): number | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.ceil((t - now) / DAY_MS));
}

/** "permanently deleted in N days" for the soonest purge, or null when there is none. */
export function purgeCountdown(iso: string | null, now: number = Date.now()): string | null {
  if (!iso) return null;
  const days = daysUntil(iso, now);
  if (days === null) return null;
  if (days === 0) return 'permanently deleted today';
  return `permanently deleted in ${days} ${days === 1 ? 'day' : 'days'}`;
}

/** Storage after the reclaimable bytes go, floored at 0; null when either figure is unknown. */
export function estimateAfterCleanup(used: number | null, reclaimable: number | null): number | null {
  if (used === null || reclaimable === null) return null;
  return Math.max(0, used - reclaimable);
}
