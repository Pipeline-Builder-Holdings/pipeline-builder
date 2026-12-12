// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The system org is administered by super admins only: platform's
 * `canManageOrgScope` refuses it to everyone else, whatever permission they
 * hold inside it (the seeded Admin Role included). The nav rows, page gates and
 * tabs whose every request rides that rule are declared `managesOrg`, so a
 * system-org admin who isn't a super admin never reaches a surface that can
 * only 403 — while a super admin in the system org, and an admin of any other
 * org, keep it.
 */
import { describe, it, expect } from '@jest/globals';
import { NAV_SECTIONS, isNavItemVisible, type NavItem } from '../src/lib/nav';
import { pageGateRefuses, resolvePageGate, resolveViewGate } from '../src/lib/page-access';
import { visibleTabIds } from '../src/lib/tabbed-pages';
import type { Permission } from '@pipeline-builder/api-core/permissions';

const ALL: Permission[] = ['members:manage', 'roles:manage', 'invitations:manage', 'org_settings:write', 'org_idp:write', 'service_accounts:manage'];
const holds = (perms: readonly string[]) => (p: Permission) => perms.includes(p);
const item = (href: string): NavItem => {
  const found = NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.href === href);
  if (!found) throw new Error(`no nav item ${href}`);
  return found;
};

const SYSTEM_ADMIN = { isAdmin: false, isSuperAdmin: false, hasPermission: holds(ALL), isSystemOrg: true };
const SYSTEM_SUPER = { isAdmin: true, isSuperAdmin: true, hasPermission: () => true, isSystemOrg: true };
const TENANT_ADMIN = { isAdmin: true, isSuperAdmin: false, hasPermission: holds(ALL), isSystemOrg: false };

describe('nav: org-management rows', () => {
  it.each(['/dashboard/settings/sso', '/dashboard/members?tab=teams'])('hides %s from a system-org admin who is not a super admin', (href) => {
    expect(item(href).managesOrg).toBe(true);
    expect(isNavItemVisible(item(href), SYSTEM_ADMIN)).toBe(false);
    expect(isNavItemVisible(item(href), SYSTEM_SUPER)).toBe(true);
    expect(isNavItemVisible(item(href), TENANT_ADMIN)).toBe(true);
  });

  it('keeps Members (the roster is readable) and Org settings (AI is not tenancy-gated)', () => {
    expect(isNavItemVisible(item('/dashboard/members'), SYSTEM_ADMIN)).toBe(true);
    expect(isNavItemVisible(item('/dashboard/settings?tab=organization'), SYSTEM_ADMIN)).toBe(true);
  });
});

describe('page gate: the SSO page', () => {
  const viewer = (v: typeof SYSTEM_ADMIN) => ({ isSuperAdmin: v.isSuperAdmin, isOrgAdmin: v.isAdmin && !v.isSuperAdmin, hasPermission: v.hasPermission, isSystemOrg: v.isSystemOrg });

  it('declares it', () => {
    expect(resolvePageGate('/dashboard/settings/sso')).toEqual({ permission: 'org_idp:write', managesOrg: true });
  });

  it('refuses a system-org admin who is not a super admin, as a super-admin surface', () => {
    expect(pageGateRefuses('/dashboard/settings/sso', viewer(SYSTEM_ADMIN))).toBe('systemAdmin');
    expect(pageGateRefuses('/dashboard/settings/sso', viewer(SYSTEM_SUPER))).toBeNull();
    expect(pageGateRefuses('/dashboard/settings/sso', viewer(TENANT_ADMIN))).toBeNull();
  });
});

describe('tabs: Members → Teams', () => {
  it('drops Teams in the system org unless the viewer is a super admin', () => {
    expect(visibleTabIds('/dashboard/members', { hasPermission: holds(ALL), isSystemOrg: true, isSuperAdmin: false }))
      .toEqual(['members', 'roles', 'invitations']);
    expect(visibleTabIds('/dashboard/members', { hasPermission: () => true, isSystemOrg: true, isSuperAdmin: true }))
      .toEqual(['members', 'teams', 'roles', 'invitations']);
    expect(visibleTabIds('/dashboard/members', { hasPermission: holds(ALL), isSystemOrg: false, isSuperAdmin: false }))
      .toEqual(['members', 'teams', 'roles', 'invitations']);
  });

  it('carries the flag into the tab link gate', () => {
    expect(resolveViewGate('/dashboard/members?tab=teams')).toEqual({ permission: 'members:manage', managesOrg: true });
  });
});
