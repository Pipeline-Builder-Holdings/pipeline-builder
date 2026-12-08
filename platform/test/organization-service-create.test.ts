// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `organizationService.create` (as a TEAM) and `checkParentEligible`.
 *
 * `parentOrgId` is a STRING column every hierarchy walk compares exactly, while
 * Mongo finds the parent by a re-cased 24-hex id. A team stored under a re-cased
 * parent id is invisible to its account: it leaves the pooled seat count and
 * the quota pool while holding locally-unlimited (-1) quotas.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockOrgFindById = jest.fn<AnyFn>();
const mockOrgCreate = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  decryptSecret: jest.fn<AnyFn>(),
  encryptSecret: jest.fn<AnyFn>(),
  isEncryptedBlob: jest.fn(() => false),
  tierAllowsTeams: (t: string | undefined) => t === 'team' || t === 'enterprise',
  PLAN_TIERS: { developer: { limits: { plugins: 5 } }, pro: { limits: { plugins: 10 } }, team: { limits: { plugins: 50 } }, enterprise: { limits: { plugins: -1 } } },
}));
jest.unstable_mockModule('../src/utils/mongo-tx.js', () => ({ withMongoTransaction: (fn: (s: unknown) => unknown) => fn({ id: 'tx' }) }));
jest.unstable_mockModule('../src/middleware/quota.js', () => ({ getOrganizationQuotaStatus: jest.fn<AnyFn>(), QuotaType: {} }));
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ quota: { tier: {} } }));
jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (id: string) => id }));
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({
  isAncestorOrg: async () => false,
  getOrgName: jest.fn<AnyFn>(),
  expandOrgScope: jest.fn<AnyFn>(),
  resolveOrgLineage: jest.fn<AnyFn>(),
}));
jest.unstable_mockModule('../src/services/org-hierarchy-service.js', () => ({ orgHierarchyService: {} }));
jest.unstable_mockModule('../src/services/roles-service.js', () => ({ seedDefaultRoles: jest.fn(async () => undefined) }));

/** A `findById(...)` query: `.select().session().lean()` chains to `doc`. */
const chain = (doc: unknown) => {
  const q: any = { select: () => q, session: () => q, lean: () => Promise.resolve(doc) };
  return q;
};

jest.unstable_mockModule('../src/models/index.js', () => ({
  PersonalAccessToken: {},
  UserPreferences: {},
  Organization: {
    findById: (...a: unknown[]) => mockOrgFindById(...a),
    create: (...a: unknown[]) => mockOrgCreate(...a),
  },
  User: { updateOne: jest.fn(async () => ({})) },
  UserOrganization: { create: jest.fn(async () => []) },
  Invitation: {},
  OrgIdpConfig: {},
  Role: {},
  RoleAssignment: {},
}));

const { organizationService } = await import('../src/services/organization-service.js');

const PARENT = 'aaaaaaaaaaaaaaaaaaaaaaaa';

beforeEach(() => {
  jest.clearAllMocks();
  mockOrgFindById.mockReturnValue(chain({ tier: 'team', featureEntitlements: ['sso'] }));
  mockOrgCreate.mockImplementation(async (rows: any[]) => [{ _id: { toString: () => 'team-1' }, ...rows[0] }]);
});

describe('organizationService.create — as a team', () => {
  it('stores parentOrgId in its canonical lowercase spelling, whatever the request cased it as', async () => {
    const result = await organizationService.create('u1', { name: 'Platform', parentOrgId: PARENT.toUpperCase() });
    const [[row]] = mockOrgCreate.mock.calls[0] as [[Record<string, unknown>]];
    expect(row.parentOrgId).toBe(PARENT);
    expect(result.parentOrgId).toBe(PARENT);
  });
});

describe('organizationService.checkParentEligible', () => {
  it('treats a soft-deleted parent as not found (no team is created under a tombstoned org)', async () => {
    mockOrgFindById.mockReturnValue(chain({ tier: 'team', deletedAt: new Date() }));
    await expect(organizationService.checkParentEligible(PARENT)).resolves.toBe('not-found');
  });

  it('accepts a live root on a tier with teams; refuses a team or a tier without teams', async () => {
    mockOrgFindById.mockReturnValue(chain({ tier: 'team', deletedAt: null }));
    await expect(organizationService.checkParentEligible(PARENT)).resolves.toBe('ok');
    mockOrgFindById.mockReturnValue(chain({ tier: 'team', parentOrgId: 'root' }));
    await expect(organizationService.checkParentEligible(PARENT)).resolves.toBe('not-root');
    mockOrgFindById.mockReturnValue(chain({ tier: 'pro' }));
    await expect(organizationService.checkParentEligible(PARENT)).resolves.toBe('tier-forbidden');
  });
});
