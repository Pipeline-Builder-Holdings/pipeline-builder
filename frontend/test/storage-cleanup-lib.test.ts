// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Storage & cleanup overview's rules, apart from rendering: which cards a
 * viewer gets (org member/admin vs system-org toolchain operator vs superadmin
 * vs a tenant), where each card links, the purge countdown and the
 * "after cleanup" estimate.
 */
import { describe, it, expect } from '@jest/globals';
import {
  CLEANUP_LINKS,
  DELETED_RESOURCE_LINKS,
  STORAGE_CLEANUP_HREF,
  daysUntil,
  estimateAfterCleanup,
  purgeCountdown,
  visibleCleanupCards,
} from '../src/lib/storage-cleanup';
import { findTab, USAGE_PATH } from '../src/lib/tabbed-pages';
import { resolveToolchainTab } from '../src/lib/page-tabs/toolchain';
import { resolveReportsTab } from '../src/lib/page-tabs/reports';
import { AUDIT_QUICK_FILTERS } from '../src/lib/audit-quick-filters';

const viewer = (permissions: string[], { isSystemOrg = false, isOrgAdmin = false } = {}) => ({
  hasPermission: (p: string) => permissions.includes(p),
  isSystemOrg,
  isOrgAdmin,
});
const all = () => true;

const MEMBER = ['pipelines:read', 'templates:read', 'plugins:read', 'compliance:read', 'dashboards:read', 'observability:read', 'reports:read', 'messages:read', 'quotas:read'];
const ORG_CARDS = ['usage', 'teams', 'plugin-versions', 'deleted', 'attachments', 'reports'];

describe('visibleCleanupCards — the gate per card', () => {
  it('a tenant org admin gets the org cards only, never the operator cards', () => {
    expect(visibleCleanupCards(viewer([...MEMBER, 'org_settings:write'], { isOrgAdmin: true }))).toEqual(ORG_CARDS);
    // Even holding the permission ids, a tenant is not the system org: no toolchain card.
    expect(visibleCleanupCards(viewer([...MEMBER, 'toolchain:operate'], { isOrgAdmin: true }))).not.toContain('toolchain');
  });

  it('a tenant member gets the org cards except the per-team breakdown (admins only)', () => {
    expect(visibleCleanupCards(viewer(MEMBER))).toEqual(ORG_CARDS.filter((c) => c !== 'teams'));
  });

  it('a system-org toolchain operator also gets the toolchain card, not the registry card', () => {
    const cards = visibleCleanupCards(viewer([...MEMBER, 'toolchain:operate'], { isSystemOrg: true }));
    expect(cards).toContain('toolchain');
    expect(cards).not.toContain('registry-gc');
  });

  it('a system-org member WITHOUT toolchain:operate gets no toolchain card', () => {
    expect(visibleCleanupCards(viewer(MEMBER, { isSystemOrg: true }))).not.toContain('toolchain');
  });

  it('a superadmin (implicit-all, system org) gets every card, registry GC included', () => {
    expect(visibleCleanupCards({ hasPermission: all, isSystemOrg: true, isOrgAdmin: true })).toEqual([...ORG_CARDS, 'toolchain', 'registry-gc']);
  });

  it('each org card follows its own read permission', () => {
    expect(visibleCleanupCards(viewer(['quotas:read']))).toEqual(['usage', 'deleted']);
    expect(visibleCleanupCards(viewer(['quotas:read'], { isOrgAdmin: true }))).toEqual(['usage', 'teams', 'deleted']);
    expect(visibleCleanupCards(viewer(['plugins:read']))).toEqual(['plugin-versions', 'deleted']);
    expect(visibleCleanupCards(viewer(['messages:read']))).toEqual(['deleted', 'attachments']);
    expect(visibleCleanupCards(viewer(['reports:read']))).toEqual(['deleted', 'reports']);
  });
});

describe('links go to the right tool and section', () => {
  it('the overview is the storage tab of Usage & billing', () => {
    expect(STORAGE_CLEANUP_HREF).toBe('/dashboard/usage?tab=storage');
    expect(findTab(USAGE_PATH, 'storage')?.label).toBe('Storage & cleanup');
  });

  it('each tool link names the tab/section that renders the tool', () => {
    expect(CLEANUP_LINKS).toEqual({
      tidy: '/dashboard/settings?tab=organization&section=pipelines#plugin-tidy',
      storageReclaim: '/dashboard/usage?tab=quotas#storage-reclaim',
      toolchainCleanup: '/dashboard/toolchain?tab=cleanup',
      registryGc: '/dashboard/registry?tool=gc',
      attachments: '/dashboard/inbox?tab=messages',
      reports: '/dashboard/reports?tab=stakeholder',
      teams: '/dashboard/members?tab=teams',
      audit: '/dashboard/audit?group=cleanup',
    });
    expect(resolveToolchainTab('cleanup', undefined).tab).toBe('cleanup');
    expect(resolveReportsTab('stakeholder', undefined).tab).toBe('stakeholder');
    expect(AUDIT_QUICK_FILTERS.cleanup.key).toBe('cleanup');
  });

  it('each deleted resource links to its own recently-deleted view', () => {
    expect(Object.fromEntries(Object.entries(DELETED_RESOURCE_LINKS).map(([k, v]) => [k, v.href]))).toEqual({
      pipeline: '/dashboard/pipelines?view=deleted',
      template: '/dashboard/templates?view=deleted',
      plugin: '/dashboard/plugins?tab=mine&view=deleted',
      'compliance-rule': '/dashboard/compliance?view=rules',
      'compliance-policy': '/dashboard/compliance?view=policies',
      message: '/dashboard/inbox?tab=messages',
      dashboard: '/dashboard/observability',
      'alert-rule': '/dashboard/observability/alert-rules',
      'alert-destination': '/dashboard/observability/alert-destinations',
      team: '/dashboard/members?tab=teams',
    });
  });
});

describe('purge countdown', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  it('counts whole days up, never below zero', () => {
    expect(daysUntil('2026-12-21T12:00:00Z', now)).toBe(10);
    expect(daysUntil('2026-12-11T13:00:00Z', now)).toBe(1);
    expect(daysUntil('2026-12-01T00:00:00Z', now)).toBe(0);
    expect(daysUntil('not a date', now)).toBeNull();
  });
  it('reads as "permanently deleted in N days"', () => {
    expect(purgeCountdown('2026-12-21T12:00:00Z', now)).toBe('permanently deleted in 10 days');
    expect(purgeCountdown('2026-12-11T13:00:00Z', now)).toBe('permanently deleted in 1 day');
    expect(purgeCountdown('2026-12-10T00:00:00Z', now)).toBe('permanently deleted today');
    expect(purgeCountdown(null, now)).toBeNull();
  });
});

describe('estimateAfterCleanup', () => {
  it('subtracts what can be reclaimed, floored at zero; unknown when either side is', () => {
    expect(estimateAfterCleanup(1000, 300)).toBe(700);
    expect(estimateAfterCleanup(100, 300)).toBe(0);
    expect(estimateAfterCleanup(null, 300)).toBeNull();
    expect(estimateAfterCleanup(1000, null)).toBeNull();
  });
});
