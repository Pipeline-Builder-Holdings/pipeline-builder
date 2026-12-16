// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pages made of gated tabs, and what each tab needs.
 *
 *   Inbox           /dashboard/inbox?tab=notifications|messages|access-requests
 *   Members         /dashboard/members?tab=members|teams|roles|invitations
 *   Usage & billing /dashboard/usage?tab=quotas|storage|billing
 *
 * Each tab has its own gate. The PAGE opens for whoever may see
 * any of its tabs (`page-access.ts` derives that from this table), and shows only
 * those tabs.
 *
 * Kept free of component imports so any link can build an href from here.
 */
import type { Permission } from '@pipeline-builder/api-core/permissions';

export interface PageTab {
  id: string;
  label: string;
  /** The permission the tab's reads require. Absent ⇒ any signed-in user. */
  permission?: Permission;
  /** Hidden while the billing service is off in this deployment. */
  requiresBillingEnabled?: boolean;
  /** The tab administers the active org (`NavItem.managesOrg`): hidden while
   *  the active org is the system org and the viewer isn't a super admin. */
  managesOrg?: boolean;
}

export const INBOX_PATH = '/dashboard/inbox';
export const MEMBERS_PATH = '/dashboard/members';
export const USAGE_PATH = '/dashboard/usage';

export const TABBED_PAGES: Readonly<Record<string, readonly PageTab[]>> = {
  [INBOX_PATH]: [
    { id: 'notifications', label: 'Notifications' },
    { id: 'messages', label: 'Messages', permission: 'messages:read' },
    { id: 'access-requests', label: 'Access requests' },
  ],
  [MEMBERS_PATH]: [
    { id: 'members', label: 'Members', permission: 'members:manage' },
    // Every team write (create, delete, export, restore) rides platform's
    // `canManageOrgScope`, and the system org has no teams anyone else could make.
    { id: 'teams', label: 'Teams', permission: 'members:manage', managesOrg: true },
    { id: 'roles', label: 'Roles', permission: 'roles:manage' },
    { id: 'invitations', label: 'Invitations', permission: 'invitations:manage' },
  ],
  [USAGE_PATH]: [
    { id: 'quotas', label: 'Quotas', permission: 'quotas:read' },
    // A summary of every cleanup tool, each card behind its tool's own gate
    // (lib/storage-cleanup.ts); the tab itself rides the quota read its header uses.
    { id: 'storage', label: 'Storage & cleanup', permission: 'quotas:read' },
    { id: 'billing', label: 'Billing', permission: 'billing:read', requiresBillingEnabled: true },
  ],
};

/** What the tab filter knows about the viewer. */
export interface TabViewer {
  hasPermission: (permission: Permission) => boolean;
  /** The billing service's state; `undefined` while the probe resolves (treated as on). */
  billingEnabled?: boolean;
  /** The ACTIVE org is the system org, and whether the viewer is a super admin:
   *  together they decide the `managesOrg` tabs. */
  isSystemOrg?: boolean;
  isSuperAdmin?: boolean;
}

/**
 * The tabs of `pathname` this viewer may see, in order. A billing-gated tab
 * drops out while billing is off; a viewer left with none is refused by the
 * page gate (`page-access.ts`), which applies the same rule.
 */
export function visibleTabs(pathname: string, viewer: TabViewer): PageTab[] {
  return (TABBED_PAGES[pathname] ?? []).filter((t) => (!t.permission || viewer.hasPermission(t.permission))
    && (!t.requiresBillingEnabled || viewer.billingEnabled !== false)
    && !(t.managesOrg && viewer.isSystemOrg && !viewer.isSuperAdmin));
}

export function visibleTabIds(pathname: string, viewer: TabViewer): string[] {
  return visibleTabs(pathname, viewer).map((t) => t.id);
}

/** The tab `tabId` of a tabbed page, if both exist. */
export function findTab(pathname: string, tabId: string | undefined): PageTab | undefined {
  return tabId ? TABBED_PAGES[pathname]?.find((t) => t.id === tabId) : undefined;
}

// ── Canonical hrefs ───────────────────────────────────────────────────────

function withQuery(path: string, query: Record<string, string | undefined>): string {
  const qs = Object.entries(query)
    .filter((e): e is [string, string] => !!e[1])
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return qs ? `${path}?${qs}` : path;
}

export const MESSAGES_HREF = `${INBOX_PATH}?tab=messages`;
export const INVITATIONS_HREF = `${MEMBERS_PATH}?tab=invitations`;
export const ROLES_HREF = `${MEMBERS_PATH}?tab=roles`;
export const USAGE_QUOTAS_HREF = `${USAGE_PATH}?tab=quotas`;
export const USAGE_BILLING_HREF = `${USAGE_PATH}?tab=billing`;

/** Billing's own sections, read from `?section=` (the page owns `?tab=`). */
const BILLING_SECTIONS = ['overview', 'plans', 'addons', 'history'] as const;
export type BillingSection = (typeof BILLING_SECTIONS)[number];
/** The query key the billing tab reads its section from. */
export const BILLING_SECTION_KEY = 'section';

/** A link to the billing tab, optionally to one section and/or a highlighted add-on. */
export function billingHref(opts: { section?: BillingSection; highlight?: string } = {}): string {
  return withQuery(USAGE_PATH, { tab: 'billing', section: opts.section, highlight: opts.highlight });
}

/** Billing's Plans section. */
export const USAGE_PLANS_HREF = billingHref({ section: 'plans' });

/** The Invitations tab, with the composer prefilled for `email`. */
export function invitationsHref(email?: string): string {
  return withQuery(MEMBERS_PATH, { tab: 'invitations', email });
}
