// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pageGateRefuses` must agree with `useAuthGuard` on every declared page.
 *
 * WHY THIS EXISTS. There are now TWO places that answer "would this route refuse
 * this viewer?": the guard, which renders `<AccessDenied>`, and
 * `pageGateRefuses`, which the org switcher calls after a switch to decide
 * whether the current page can come along. If they disagree the switcher either
 * strands someone on a refusal page (the bug it was added to remove) or
 * redirects away from a page that would have worked.
 *
 * The guard's own logic is not importable in isolation — it is a hook wound
 * through routing, onboarding and enrolment — so this re-states its three
 * requirements, in its order, and checks the helper against them for every
 * declared pathname and a spread of viewers. A change to either side that is
 * not mirrored fails here.
 */

import { describe, it, expect } from '@jest/globals';
import { declaredPagePaths, resolvePageGate, pageGateRefuses } from '../src/lib/page-access';

/**
 * The guard's rule, transcribed from `useAuthGuard` (the `accessDenied` ternary):
 * system-admin first, then admin, then the permission.
 */
function guardWouldRefuse(
  pathname: string,
  v: { isSuperAdmin: boolean; isOrgAdmin: boolean; permissions: string[]; billingEnabled?: boolean; isSystemOrg?: boolean },
): 'systemAdmin' | 'systemOrg' | 'admin' | 'permission' | 'billingDisabled' | null {
  const gate = resolvePageGate(pathname);
  const isAdmin = v.isSuperAdmin || v.isOrgAdmin;
  // A `managesOrg` page is a super-admin surface while the active org is the system org.
  if ((gate.systemAdminOnly || (gate.managesOrg && v.isSystemOrg)) && !v.isSuperAdmin) return 'systemAdmin';
  // A system-org-only page refuses every other org, superadmins included.
  if (gate.systemOrgOnly && !v.isSystemOrg) return 'systemOrg';
  if (gate.adminOnly && !isAdmin) return 'admin';
  // `hasPermission` grants a superadmin everything.
  if (gate.permission && !(v.isSuperAdmin || v.permissions.includes(gate.permission))) return 'permission';
  // A merged page opens for a holder of ANY of its tabs' gates; a billing tab
  // counts only while the billing service is on (undefined counts as on).
  if (gate.anyOf?.length && !gate.anyOf.some((g) => (v.isSuperAdmin || v.permissions.includes(g.permission))
    && (!g.requiresBillingEnabled || v.billingEnabled !== false))) return 'permission';
  // A page that needs the billing service, once the probe says it is off.
  if (gate.requiresBillingEnabled && v.billingEnabled === false) return 'billingDisabled';
  return null;
}

const VIEWERS = [
  { name: 'superadmin', isSuperAdmin: true, isOrgAdmin: false, permissions: [] as string[] },
  { name: 'org admin, no permissions', isSuperAdmin: false, isOrgAdmin: true, permissions: [] as string[] },
  { name: 'plain member', isSuperAdmin: false, isOrgAdmin: false, permissions: [] as string[] },
  // Holds the seeded Admin Role's grants inside the system org, which confer
  // no authority over the system org itself.
  { name: 'system-org admin, not a super admin', isSuperAdmin: false, isOrgAdmin: false, isSystemOrg: true, permissions: ['org_settings:write', 'org_idp:write', 'members:manage', 'roles:manage'] as string[] },
  { name: 'superadmin in the system org', isSuperAdmin: true, isOrgAdmin: false, isSystemOrg: true, permissions: [] as string[] },
  { name: 'superadmin on a billing-disabled install', isSuperAdmin: true, isOrgAdmin: false, isSystemOrg: true, billingEnabled: false, permissions: [] as string[] },
];

describe('pageGateRefuses agrees with useAuthGuard', () => {
  it('matches the guard for every declared page and every viewer shape', () => {
    const disagreements: string[] = [];
    for (const path of declaredPagePaths()) {
      for (const v of VIEWERS) {
        const expected = guardWouldRefuse(path, v);
        const actual = pageGateRefuses(path, {
          isSuperAdmin: v.isSuperAdmin,
          isOrgAdmin: v.isOrgAdmin,
          hasPermission: (p) => v.isSuperAdmin || v.permissions.includes(p),
          isSystemOrg: 'isSystemOrg' in v ? v.isSystemOrg : false,
          billingEnabled: 'billingEnabled' in v ? v.billingEnabled : undefined,
        });
        if (expected !== actual) {
          disagreements.push(`${path} / ${v.name}: guard=${expected} helper=${actual}`);
        }
      }
    }
    expect(disagreements).toEqual([]);
  });

  // Each viewer also gets the page's OWN permission, so the permission branch is
  // exercised as a pass and not only as a refusal.
  it('matches the guard when the viewer holds exactly the page permission', () => {
    const disagreements: string[] = [];
    for (const path of declaredPagePaths()) {
      const gate = resolvePageGate(path);
      if (!gate.permission) continue;
      const v = { isSuperAdmin: false, isOrgAdmin: true, permissions: [gate.permission] };
      const expected = guardWouldRefuse(path, v);
      const actual = pageGateRefuses(path, {
        isSuperAdmin: false,
        isOrgAdmin: true,
        hasPermission: (p) => v.permissions.includes(p),
      });
      if (expected !== actual) disagreements.push(`${path}: guard=${expected} helper=${actual}`);
    }
    expect(disagreements).toEqual([]);
  });

  it('lets a billing-only viewer onto Usage & billing only while billing is on', () => {
    const billingOnly = (billingEnabled: boolean) => ({
      isSuperAdmin: false, isOrgAdmin: false, hasPermission: (p: string) => p === 'billing:read', billingEnabled,
    });
    expect(pageGateRefuses('/dashboard/usage', billingOnly(false))).toBe('permission');
    expect(pageGateRefuses('/dashboard/usage', billingOnly(true))).toBeNull();
    for (const billingEnabled of [true, false]) {
      const v = { isSuperAdmin: false, isOrgAdmin: false, permissions: ['billing:read'], billingEnabled };
      expect(guardWouldRefuse('/dashboard/usage', v)).toBe(pageGateRefuses('/dashboard/usage', billingOnly(billingEnabled)));
    }
    // Quotas needs no billing service.
    expect(pageGateRefuses('/dashboard/usage', {
      isSuperAdmin: false, isOrgAdmin: false, hasPermission: (p) => p === 'quotas:read', billingEnabled: false,
    })).toBeNull();
  });

  it('a superadmin switching into a tenant org leaves a system-org-only page', () => {
    // The org switcher asks this after the switch; a superadmin bypasses every
    // permission, so the system-org rule is the only thing that can refuse.
    const superadmin = (isSystemOrg: boolean) => ({ isSuperAdmin: true, isOrgAdmin: false, hasPermission: () => true, isSystemOrg });
    for (const path of ['/dashboard/admin/runners', '/dashboard/admin/runner-signing-keys', '/dashboard/admin/cascade', '/dashboard/toolchain', '/dashboard/admin/ecosystem']) {
      expect(pageGateRefuses(path, superadmin(false))).toBe('systemOrg');
      expect(pageGateRefuses(path, superadmin(true))).toBeNull();
    }
  });

  it('the Ecosystem console admits either ecosystem permission and nothing else', () => {
    const holder = (perms: string[]) => ({ isSuperAdmin: false, isOrgAdmin: false, hasPermission: (p: string) => perms.includes(p), isSystemOrg: true });
    expect(pageGateRefuses('/dashboard/admin/ecosystem', holder(['publishers:verify']))).toBeNull();
    expect(pageGateRefuses('/dashboard/admin/ecosystem', holder(['plugins:moderate']))).toBeNull();
    expect(pageGateRefuses('/dashboard/admin/ecosystem', holder(['orgs:read']))).toBe('permission');
  });

  it('a billing page is refused once billing is known to be off, not while probing', () => {
    const op = (billingEnabled?: boolean) => ({ isSuperAdmin: true, isOrgAdmin: false, hasPermission: () => true, isSystemOrg: true, billingEnabled });
    expect(pageGateRefuses('/dashboard/admin/billing', op(false))).toBe('billingDisabled');
    expect(pageGateRefuses('/dashboard/admin/billing', op(undefined))).toBeNull();
    expect(pageGateRefuses('/dashboard/campaigns', op(false))).toBe('billingDisabled');
  });

  it('returns null for an undeclared pathname rather than blacking it out', () => {
    expect(pageGateRefuses('/dashboard/not-a-page', {
      isSuperAdmin: false, isOrgAdmin: false, hasPermission: () => false,
    })).toBeNull();
  });

  it('reports the FIRST unmet requirement, so the message names the strongest one', () => {
    // A system-admin page also carries no permission gate; the sysadmin branch
    // must win over everything else for a plain member.
    const sysadminPage = declaredPagePaths().find((p) => resolvePageGate(p).systemAdminOnly);
    expect(sysadminPage).toBeDefined();
    expect(pageGateRefuses(sysadminPage!, {
      isSuperAdmin: false, isOrgAdmin: true, hasPermission: () => true,
    })).toBe('systemAdmin');
  });
  it('Audit activity is for org admins, as every one of its ops-center panels is', () => {
    // ops-center marks every audit-store panel `adminOnly`: a member holding
    // only `observability:read` got the page and then a 403 per panel.
    const path = '/dashboard/observability/audit-activity';
    expect(pageGateRefuses(path, { isSuperAdmin: false, isOrgAdmin: false, hasPermission: () => true })).toBe('admin');
    expect(pageGateRefuses(path, { isSuperAdmin: false, isOrgAdmin: true, hasPermission: () => true })).toBeNull();
  });
});
