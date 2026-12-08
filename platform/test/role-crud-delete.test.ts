// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `deleteRole` — a deleted custom Role must leave nothing that still names it.
 *
 * IdP group mappings carry `roleIds`; a dangling id there survives the Role, so
 * the mapping keeps promising a grant that no longer exists (and the id would
 * resolve again were a Role ever re-created under it). The pull runs in the
 * SAME transaction as the delete.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockRoleFindOne = jest.fn<AnyFn>();
const mockRoleDeleteOne = jest.fn<AnyFn>(async () => ({ deletedCount: 1 }));
const mockRaFind = jest.fn<AnyFn>();
const mockRaDeleteMany = jest.fn<AnyFn>(async () => ({}));
const mockUserUpdateMany = jest.fn<AnyFn>(async () => ({}));
const mockMappingUpdateMany = jest.fn<AnyFn>(async () => ({ modifiedCount: 1 }));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (id: string) => id }));
jest.unstable_mockModule('../src/helpers/session-revocation.js', () => ({
  publishUserRevocation: jest.fn(async () => true),
  publishUsersRevocation: jest.fn(async () => true),
}));
jest.unstable_mockModule('../src/services/roles-service.js', () => ({ recomputeUserOrgRole: jest.fn(async () => undefined) }));
jest.unstable_mockModule('../src/utils/mongo-tx.js', () => ({ withMongoTransaction: (cb: (s: unknown) => unknown) => cb({ id: 'tx' }) }));
jest.unstable_mockModule('../src/models/index.js', () => ({
  PersonalAccessToken: {},
  UserPreferences: {},
  Role: { findOne: (...a: unknown[]) => mockRoleFindOne(...a), deleteOne: (...a: unknown[]) => mockRoleDeleteOne(...a) },
  RoleAssignment: { find: (...a: unknown[]) => mockRaFind(...a), deleteMany: (...a: unknown[]) => mockRaDeleteMany(...a) },
  User: { updateMany: (...a: unknown[]) => mockUserUpdateMany(...a) },
  UserOrganization: {},
  IdpGroupMapping: { updateMany: (...a: unknown[]) => mockMappingUpdateMany(...a) },
}));

const { deleteRole } = await import('../src/services/role-crud.js');

const ADMIN = { isSuperAdmin: false, isOrgAdmin: true, permissions: [] as string[] };

beforeEach(() => {
  jest.clearAllMocks();
  mockRoleFindOne.mockReturnValue({ select: async () => ({ name: 'Auditors', system: false, grantsRole: 'member', permissions: ['audit:read'] }) });
  mockRaFind.mockReturnValue({ session: () => ({ select: () => ({ lean: async () => [] }) }) });
});

describe('deleteRole', () => {
  it('pulls the Role id from every IdP group mapping of the org, inside the delete transaction', async () => {
    await deleteRole('org-1', 'role-9', ADMIN);

    expect(mockMappingUpdateMany).toHaveBeenCalledWith(
      { organizationId: 'org-1', roleIds: 'role-9' },
      { $pull: { roleIds: 'role-9' } },
      { session: { id: 'tx' } },
    );
    expect(mockRoleDeleteOne).toHaveBeenCalled();
  });

  it('touches no mapping when the Role is built-in (refused before any write)', async () => {
    mockRoleFindOne.mockReturnValue({ select: async () => ({ name: 'Admin', system: true, grantsRole: 'admin' }) });
    await expect(deleteRole('org-1', 'role-1', ADMIN)).rejects.toThrow('RL_SYSTEM_IMMUTABLE');
    expect(mockMappingUpdateMany).not.toHaveBeenCalled();
  });
});
