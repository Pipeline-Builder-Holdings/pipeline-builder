// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for auth-helpers: the read-only-impersonation write classifier
 * (`isMutationPermission`) plus the basic role/permission guards.
 *
 * `isMutationPermission` is the pure core of the app-wide read-only gate:
 * `useAuthGuard`'s `can()` returns false for any mutation permission while a
 * read-only impersonation session is active, so write controls disable
 * everywhere. The backend rejects every non-GET under an impersonation token,
 * so a misclassification here would surface an enabled button that only 403s.
 */
import { describe, it, expect } from '@jest/globals';
import {
  isMutationPermission,
  hasPermission,
  isSystemAdmin,
  isOrgAdmin,
  canManageActiveOrg,
} from '../src/lib/auth-helpers';
import { PERMISSION_CATALOG } from '@pipeline-builder/api-core/permissions';
import type { User } from '../src/types';

describe('isMutationPermission', () => {
  it('treats :write permissions as mutations', () => {
    expect(isMutationPermission('pipelines:write')).toBe(true);
    expect(isMutationPermission('plugins:write')).toBe(true);
    expect(isMutationPermission('observability:write')).toBe(true);
  });

  it('treats :manage permissions as mutations', () => {
    expect(isMutationPermission('members:manage')).toBe(true);
    expect(isMutationPermission('roles:manage')).toBe(true);
    expect(isMutationPermission('invitations:manage')).toBe(true);
    expect(isMutationPermission('billing:manage')).toBe(true);
  });

  it('treats org_settings:write as a mutation', () => {
    expect(isMutationPermission('org_settings:write')).toBe(true);
  });

  it('treats :read and :rollup permissions as non-mutations', () => {
    expect(isMutationPermission('pipelines:read')).toBe(false);
    expect(isMutationPermission('reports:read')).toBe(false);
    expect(isMutationPermission('quotas:read')).toBe(false);
    expect(isMutationPermission('billing:read')).toBe(false);
    // reports:rollup is a read-visibility scope (a GET affordance), not a write.
    expect(isMutationPermission('reports:rollup')).toBe(false);
  });

  it('treats :publish permissions as mutations', () => {
    // Publishing makes an entity public — a write, disabled under read-only.
    expect(isMutationPermission('pipelines:publish')).toBe(true);
    expect(isMutationPermission('plugins:publish')).toBe(true);
  });

  // Every catalog id must classify one way or the other, and the two classes
  // must partition the catalog exactly (no id both read AND write). This keeps
  // the classifier honest as the catalog grows. Read-class verbs are `:read`
  // (view) and `:rollup` (view scope); everything else is a mutation.
  it('classifies every catalog permission as read xor write', () => {
    for (const { id } of PERMISSION_CATALOG) {
      const isWrite = isMutationPermission(id);
      const looksRead = id.endsWith(':read') || id.endsWith(':rollup');
      // A read-class id must never be a mutation; any other id must be a mutation.
      expect(isWrite).toBe(!looksRead);
    }
  });
});

describe('hasPermission / role guards', () => {
  const member: User = {
    id: 'u1', username: 'm', email: 'm@x.io', role: 'member',
    permissions: ['pipelines:read', 'pipelines:write'],
  } as User;
  const superAdmin: User = { id: 'u2', username: 's', email: 's@x.io', role: 'member', isSuperAdmin: true } as User;
  const owner: User = { id: 'u3', username: 'o', email: 'o@x.io', role: 'owner' } as User;

  it('grants a held permission and denies an unheld one', () => {
    expect(hasPermission(member, 'pipelines:write')).toBe(true);
    expect(hasPermission(member, 'billing:manage')).toBe(false);
  });

  it('superadmin implicitly holds every permission', () => {
    expect(hasPermission(superAdmin, 'billing:manage')).toBe(true);
    expect(isSystemAdmin(superAdmin)).toBe(true);
  });

  it('org admin/owner is not a system admin', () => {
    expect(isSystemAdmin(owner)).toBe(false);
    expect(isOrgAdmin(owner)).toBe(true);
    expect(isOrgAdmin(superAdmin)).toBe(false);
  });

  it('an owner/admin of the SYSTEM org is not an org admin (the server refuses them too)', () => {
    const systemOrgAdmin = { ...owner, role: 'admin', organizationId: '000000000000000000000001' } as User;
    expect(isOrgAdmin(systemOrgAdmin)).toBe(false);
    expect(isOrgAdmin({ ...owner, organizationId: 'org-1' } as User)).toBe(true);
  });

  it('is null-safe', () => {
    expect(hasPermission(null, 'pipelines:read')).toBe(false);
    expect(isSystemAdmin(null)).toBe(false);
    expect(isOrgAdmin(null)).toBe(false);
  });
});

// The frontend twin of platform's `canManageOrgScope` for the ACTIVE org: the
// permission, AND the active org is not the system org unless the caller is a
// super admin (a permission delegated inside the system org confers nothing).
describe('canManageActiveOrg', () => {
  const SYSTEM_ORG = '000000000000000000000001';
  const admin = (organizationId: string, extra: Partial<User> = {}) => ({
    id: 'u1', username: 'a', email: 'a@x.io', role: 'admin', organizationId,
    permissions: ['org_settings:write', 'members:manage'], ...extra,
  }) as User;

  it('grants a held permission in a normal org', () => {
    expect(canManageActiveOrg(admin('org-1'), 'org_settings:write')).toBe(true);
  });

  it('refuses an unheld permission in a normal org', () => {
    expect(canManageActiveOrg(admin('org-1'), 'roles:manage')).toBe(false);
  });

  it('refuses a system-org admin who is not a super admin, whatever they hold', () => {
    expect(canManageActiveOrg(admin(SYSTEM_ORG), 'org_settings:write')).toBe(false);
    expect(canManageActiveOrg(admin(SYSTEM_ORG.toUpperCase()), 'members:manage')).toBe(false);
  });

  it('grants a super admin in the system org, and in a tenant org', () => {
    expect(canManageActiveOrg(admin(SYSTEM_ORG, { permissions: [], isSuperAdmin: true }), 'org_settings:write')).toBe(true);
    expect(canManageActiveOrg(admin('org-1', { permissions: [], isSuperAdmin: true }), 'roles:manage')).toBe(true);
  });

  it('is null-safe', () => {
    expect(canManageActiveOrg(null, 'org_settings:write')).toBe(false);
  });
});
