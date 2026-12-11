// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * QuotaService paths the pooled / route suites don't reach: the unpooled own
 * read, registry storage filling, tier-aware defaults for a missing stored
 * limit, and the refund edge cases (flat snapshot, unresolvable pool, a team's
 * own counter failing to follow).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { MOCK_TIER_NAMES, mockPlanTiers } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

/**
 * EVERY real tier, not just the two this suite spells numbers for.
 *
 * `defaultLimitExpr` emits one `$switch` branch per `PLAN_TIERS` key, and the
 * fixture used to carry two — so the branch assertion below compared two
 * branches and would have passed against an implementation that silently
 * dropped the rest of the ladder. `mockPlanTiers` fills the tiers a suite does
 * not care about with uncapped limits, so the map is exhaustive over the real
 * `VALID_TIERS` without hand-listing six tiers' worth of numbers here.
 */
const PLAN_TIERS = mockPlanTiers({
  developer: { plugins: 10, automationCalls: 20_000, storageBytes: 1000 },
  pro: { plugins: 25, automationCalls: 50_000, storageBytes: 5000 },
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  isValidTier: () => true,
  ValidationError: class ValidationError extends Error {},
  DEFAULT_TIER: 'developer',
  VALID_QUOTA_TYPES: ['plugins', 'automationCalls', 'storageBytes'],
  PLAN_TIERS,
  VALID_TIERS: [...MOCK_TIER_NAMES],
}));

type Lookup = { self: unknown; parentOrgId?: string; hasChildren: boolean };
const findOrgWithHierarchy = jest.fn<(id: string, fields: string) => Promise<Lookup>>();
const resolveRootOrgId = jest.fn<(id: string) => Promise<string>>();
const expandOrgScope = jest.fn<(id: string) => Promise<string[]>>();
const getParentOrgId = jest.fn<(id: string) => Promise<string | undefined>>();
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({
  findOrgWithHierarchy, resolveRootOrgId, expandOrgScope, getParentOrgId,
}));

const findOneAndUpdate = jest.fn<AnyFn>();
const findById = jest.fn<AnyFn>();
const find = jest.fn<AnyFn>();
const updateOne = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/models/organization.js', () => ({
  Organization: { findOneAndUpdate, findById, find, updateOne },
}));

const fetchStorageBytes = jest.fn<AnyFn>();
const fetchOrgStorageBytes = jest.fn<(id: string) => Promise<number | null>>();
jest.unstable_mockModule('../src/services/storage-usage.js', () => ({ fetchStorageBytes, fetchOrgStorageBytes }));

jest.unstable_mockModule('../src/config.js', () => ({
  config: { quota: { resetDays: 3, poolFallbackTtlMs: 0, defaults: { plugins: 10, automationCalls: 20_000, storageBytes: 1000 } } },
}));

const { quotaService } = await import('../src/services/quota-service.js');
const { defaultLimitFor, defaultLimitExpr } = await import('../src/helpers/quota-helpers.js');

const future = new Date(Date.now() + 86_400_000);
const leanOnce = (row: unknown) => ({ select: () => ({ lean: async () => row }) });

beforeEach(() => {
  jest.clearAllMocks();
  fetchStorageBytes.mockResolvedValue(null);
  fetchOrgStorageBytes.mockResolvedValue(null);
  updateOne.mockResolvedValue({ acknowledged: true });
});

describe('tier-aware defaults for a missing stored limit', () => {
  it('reads the org\'s TIER preset, falling back to the unprovisioned default', () => {
    expect(defaultLimitFor('pro', 'automationCalls')).toBe(50_000);
    expect(defaultLimitFor('nonsense', 'automationCalls')).toBe(20_000);
    expect(defaultLimitFor(undefined, 'plugins')).toBe(10);
  });

  it('builds the same choice as a Mongo $switch over $tier — one branch per tier', () => {
    // Expected branches are derived from the real tier NAME list against the
    // fixture's limits, so this fails if the expression stops covering a tier.
    // Hand-listing them is what let a two-tier fixture pass as complete.
    expect(defaultLimitExpr('automationCalls')).toEqual({
      $switch: {
        branches: MOCK_TIER_NAMES.map((tier) => ({
          case: { $eq: ['$tier', tier] },
          then: PLAN_TIERS[tier].limits.automationCalls,
        })),
        default: 20_000,
      },
    });
    // Guards the derivation itself: six tiers today, and never silently one.
    expect(MOCK_TIER_NAMES.length).toBeGreaterThan(2);
  });

  it('a Pro org with no stored automationCalls limit is read at Pro\'s preset', async () => {
    findOrgWithHierarchy.mockResolvedValue({
      self: { _id: 'o', name: 'O', slug: 'o', tier: 'pro', quotas: { plugins: 25 }, usage: {} },
      hasChildren: false,
    });
    const quota = await quotaService.findByOrgId('o');
    expect(quota.quotas.automationCalls.limit).toBe(50_000);
    expect(quota.periodDays).toBe(3);
  });
});

describe('findOwnByOrgId (unpooled)', () => {
  it('returns the org\'s own row with no pool overlay', async () => {
    findById.mockReturnValue(leanOnce({ _id: 'team-a', name: 'A', slug: 'a', tier: 'pro', quotas: { plugins: -1 }, usage: { plugins: { used: 4, resetAt: future } } }));
    const quota = await quotaService.findOwnByOrgId('team-a');
    expect(quota.quotas.plugins).toMatchObject({ limit: -1, used: 4 });
    expect(quota.pool).toBeUndefined();
    expect(findOrgWithHierarchy).not.toHaveBeenCalled();
  });

  it('a missing org reads as the default response', async () => {
    findById.mockReturnValue(leanOnce(null));
    expect((await quotaService.findOwnByOrgId('ghost')).isDefault).toBe(true);
  });

  it('fills the org\'s OWN registry storage (billing\'s usage-by-team), even under a -1 team limit', async () => {
    findById.mockReturnValue(leanOnce({ _id: 'team-a', name: 'A', slug: 'a', tier: 'pro', quotas: { storageBytes: -1 }, usage: {} }));
    fetchOrgStorageBytes.mockResolvedValue(700);
    const quota = await quotaService.findOwnByOrgId('team-a');
    expect(fetchOrgStorageBytes).toHaveBeenCalledWith('team-a');
    expect(fetchStorageBytes).not.toHaveBeenCalled();
    expect(quota.quotas.storageBytes).toMatchObject({ used: 700, limit: -1, remaining: -1 });
  });

  it('an unmeasurable own namespace leaves the stored 0', async () => {
    findById.mockReturnValue(leanOnce({ _id: 'team-a', name: 'A', slug: 'a', tier: 'pro', quotas: { storageBytes: 1000 }, usage: {} }));
    const quota = await quotaService.findOwnByOrgId('team-a');
    expect(quota.quotas.storageBytes).toMatchObject({ used: 0, remaining: 1000 });
  });
});

describe('findStorageBreakdown', () => {
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ _id: id, name: id.toUpperCase(), slug: id, tier: 'developer', quotas: {}, usage: {}, ...extra });
  /** Organization.find: the pool-rows read (`$in` with tier/quotas) and the team-names read (`name slug`). */
  function orgFind(rows: Array<Record<string, unknown>>) {
    find.mockImplementation((filter: { _id?: { $in?: string[] } }) => ({
      select: () => ({ lean: async () => rows.filter((r) => filter._id?.$in?.includes(r._id as string) ?? true) }),
    }));
  }

  it('a flat org: used = own, teams [], measured even when unlimited', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: row('o', { quotas: { storageBytes: -1 } }), hasChildren: false });
    fetchOrgStorageBytes.mockResolvedValue(300);
    const b = await quotaService.findStorageBreakdown('o');
    expect(b).toEqual({ orgId: 'o', used: 300, limit: -1, own: 300, teams: [], truncated: false });
    expect(expandOrgScope).not.toHaveBeenCalled();
    expect(fetchStorageBytes).not.toHaveBeenCalled();
  });

  it('a flat org that cannot be measured reads null, not 0', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: row('o', { quotas: { storageBytes: 1000 } }), hasChildren: false });
    const b = await quotaService.findStorageBreakdown('o');
    expect(b).toMatchObject({ used: null, own: null, limit: 1000, teams: [] });
  });

  it('a pool root: used = the pool total, teams (every depth) with names, sorted bytes desc then name; an unmeasured team is null', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: row('root', { quotas: { storageBytes: 10_000 } }), hasChildren: true });
    expandOrgScope.mockResolvedValue(['root', 'b', 'a', 'c', 'deep']);
    orgFind([row('root', { quotas: { storageBytes: 10_000 } }), row('a'), row('b'), row('c'), row('deep', { name: 'Deep', slug: undefined })]);
    const bytes: Record<string, number | null> = { root: 100, a: 50, b: 50, c: null, deep: 900 };
    fetchOrgStorageBytes.mockImplementation(async (id) => bytes[id] ?? null);
    fetchStorageBytes.mockResolvedValue(1_100);

    const b = await quotaService.findStorageBreakdown('root');
    expect(fetchStorageBytes).toHaveBeenCalledWith(['root', 'b', 'a', 'c', 'deep']);
    expect(b).toEqual({
      orgId: 'root',
      used: 1_100,
      limit: 10_000,
      own: 100,
      truncated: false,
      teams: [
        { orgId: 'deep', name: 'Deep', bytes: 900 },
        { orgId: 'a', name: 'A', slug: 'a', bytes: 50 },
        { orgId: 'b', name: 'B', slug: 'b', bytes: 50 },
        { orgId: 'c', name: 'C', slug: 'c', bytes: null },
      ],
    });
  });

  it('a team caller sees only its own subtree (never the parent or siblings), with the pool total as used', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: row('t1'), parentOrgId: 'root', hasChildren: true });
    resolveRootOrgId.mockResolvedValue('root');
    expandOrgScope.mockImplementation(async (id) => (id === 'root' ? ['root', 't1', 't2', 't1a'] : ['t1', 't1a']));
    orgFind([row('root', { quotas: { storageBytes: 5_000 } }), row('t1'), row('t2'), row('t1a')]);
    fetchOrgStorageBytes.mockImplementation(async (id) => ({ root: 1, t1: 10, t2: 20, t1a: 30 } as Record<string, number>)[id]);
    fetchStorageBytes.mockResolvedValue(61);

    const b = await quotaService.findStorageBreakdown('t1');
    expect(b).toMatchObject({ orgId: 't1', used: 61, limit: 5_000, own: 10 });
    expect(b.teams).toEqual([{ orgId: 't1a', name: 'T1A', slug: 't1a', bytes: 30 }]);
    expect(fetchOrgStorageBytes).not.toHaveBeenCalledWith('root');
    expect(fetchOrgStorageBytes).not.toHaveBeenCalledWith('t2');
  });

  it('a leaf team: teams [], used is still the pool total', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: row('t2'), parentOrgId: 'root', hasChildren: false });
    resolveRootOrgId.mockResolvedValue('root');
    expandOrgScope.mockResolvedValue(['root', 't2']);
    orgFind([row('root', { quotas: { storageBytes: 5_000 } }), row('t2')]);
    fetchOrgStorageBytes.mockResolvedValue(20);
    fetchStorageBytes.mockResolvedValue(25);
    expect(await quotaService.findStorageBreakdown('t2')).toEqual({ orgId: 't2', used: 25, limit: 5_000, own: 20, teams: [], truncated: false });
  });

  it('reads at most STORAGE_BREAKDOWN_MAX_TEAMS teams and flags truncated', async () => {
    const { STORAGE_BREAKDOWN_MAX_TEAMS } = await import('../src/services/quota-service.js');
    const ids = Array.from({ length: STORAGE_BREAKDOWN_MAX_TEAMS + 5 }, (_, i) => `t${i}`);
    findOrgWithHierarchy.mockResolvedValue({ self: row('root', { quotas: { storageBytes: 1 } }), hasChildren: true });
    expandOrgScope.mockResolvedValue(['root', ...ids]);
    orgFind([row('root', { quotas: { storageBytes: 1 } }), ...ids.map((id) => row(id))]);
    fetchOrgStorageBytes.mockResolvedValue(1);
    const b = await quotaService.findStorageBreakdown('root');
    expect(b.truncated).toBe(true);
    expect(b.teams).toHaveLength(STORAGE_BREAKDOWN_MAX_TEAMS);
    // own + the capped teams; the pool total goes through fetchStorageBytes.
    expect(fetchOrgStorageBytes).toHaveBeenCalledTimes(STORAGE_BREAKDOWN_MAX_TEAMS + 1);
  });
});

describe('registry storage filling', () => {
  const flat = { _id: 'o', name: 'O', slug: 'o', tier: 'developer', quotas: { storageBytes: 1000 }, usage: {} };

  it('fills a flat org\'s storageBytes.used from the registry', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: flat, hasChildren: false });
    fetchStorageBytes.mockResolvedValue(400);
    const quota = await quotaService.findByOrgId('o');
    expect(fetchStorageBytes).toHaveBeenCalledWith(['o']);
    expect(quota.quotas.storageBytes).toMatchObject({ used: 400, remaining: 600 });
  });

  it('a pool reports its whole subtree against the pooled cap', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: flat, hasChildren: true });
    expandOrgScope.mockResolvedValue(['o', 't']);
    find.mockReturnValue({ select: () => ({ lean: async () => [{ ...flat, quotas: { storageBytes: 8_000 } }, { _id: 't', usage: {} }] }) });
    fetchStorageBytes.mockResolvedValue(5_000);
    const quota = await quotaService.findByOrgId('o');
    expect(fetchStorageBytes).toHaveBeenCalledWith(['o', 't']);
    expect(quota.quotas.storageBytes).toMatchObject({ used: 5_000, remaining: 3_000 });
  });

  it('unlimited storage is never measured: the registry walk has no figure to compare against', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { ...flat, quotas: { storageBytes: -1 } }, hasChildren: false });
    const quota = await quotaService.findByOrgId('o');
    expect(fetchStorageBytes).not.toHaveBeenCalled();
    expect(quota.quotas.storageBytes).toMatchObject({ limit: -1, remaining: -1 });
  });

  it('the push gate\'s read for an unlimited org skips the registry and stays allowed', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { ...flat, quotas: { storageBytes: -1 } }, hasChildren: false });
    resolveRootOrgId.mockResolvedValue('o');
    const status = await quotaService.getQuotaStatus('o', 'storageBytes');
    expect(fetchStorageBytes).not.toHaveBeenCalled();
    expect(expandOrgScope).not.toHaveBeenCalled();
    expect(status).toMatchObject({ limit: -1, allowed: true });
  });

  it('the push gate\'s single-type read asks for a COMPLETE account total, and an unknown one leaves the stored 0', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: flat, hasChildren: false });
    resolveRootOrgId.mockResolvedValue('o');
    expandOrgScope.mockResolvedValue(['o', 't']);
    fetchStorageBytes.mockResolvedValue(null);
    const status = await quotaService.getQuotaStatus('o', 'storageBytes');
    expect(fetchStorageBytes).toHaveBeenCalledWith(['o', 't'], { requireAll: true });
    expect(status.used).toBe(0);
  });

  it('an unmeasurable registry, or a failing scope walk, leaves 0', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: flat, hasChildren: false });
    expect((await quotaService.findByOrgId('o')).quotas.storageBytes.used).toBe(0);
    fetchStorageBytes.mockRejectedValue(new Error('boom'));
    expect((await quotaService.findByOrgId('o')).quotas.storageBytes.used).toBe(0);
  });
});

describe('refund edge cases', () => {
  it('flat org: snapshot match applies; mismatch reports current state as not applied; gone → null', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 'o' }, hasChildren: false });

    findOneAndUpdate.mockResolvedValueOnce({ tier: 'developer', quotas: { plugins: 10 }, usage: { plugins: { used: 2, resetAt: future } } });
    expect(await quotaService.decrementUsage('o', 'plugins', 1, { resetAtSnapshot: future.toISOString() }))
      .toMatchObject({ applied: true, rootOrgId: 'o', quota: { used: 2 } });
    expect((findOneAndUpdate.mock.calls[0] as [Record<string, unknown>])[0].$expr).toBeDefined();

    findOneAndUpdate.mockResolvedValueOnce(null);
    findById.mockResolvedValueOnce({ tier: 'developer', quotas: {}, usage: {} });
    expect(await quotaService.decrementUsage('o', 'plugins', 1, { resetAtSnapshot: future.toISOString() }))
      .toMatchObject({ applied: false, quota: { limit: 10, used: 0 } });

    findOneAndUpdate.mockResolvedValueOnce(null);
    findById.mockResolvedValueOnce(null);
    expect(await quotaService.decrementUsage('o', 'plugins', 1, { resetAtSnapshot: future.toISOString() })).toBeNull();

    findOneAndUpdate.mockResolvedValueOnce(null);
    expect(await quotaService.decrementUsage('o', 'plugins', 1)).toBeNull();
  });

  it('a team whose root is unresolvable still refunds its own counter (a refund never 503s)', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 't' }, parentOrgId: 'root', hasChildren: false });
    resolveRootOrgId.mockRejectedValue(new Error('walk failed'));
    getParentOrgId.mockResolvedValue('root');
    findOneAndUpdate.mockResolvedValue({ quotas: {}, usage: { plugins: { used: 0, resetAt: future } } });

    const result = await quotaService.decrementUsage('t', 'plugins', 1);
    expect(result).toMatchObject({ applied: true, rootOrgId: 't' });
    expect((findOneAndUpdate.mock.calls[0] as [Record<string, unknown>])[0]._id).toBe('t');
  });

  it('an unexpected refund failure is NOT swallowed', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 't' }, parentOrgId: 'root', hasChildren: false });
    resolveRootOrgId.mockResolvedValue('root');
    findOneAndUpdate.mockRejectedValue(new Error('mongo down'));
    await expect(quotaService.decrementUsage('t', 'plugins', 1)).rejects.toThrow('mongo down');
  });

  it('a team\'s own counter failing to follow never undoes a granted increment or refund', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 't' }, parentOrgId: 'root', hasChildren: false });
    resolveRootOrgId.mockResolvedValue('root');
    updateOne.mockRejectedValue(new Error('team write failed'));
    findOneAndUpdate.mockResolvedValue({ tier: 'pro', quotas: {}, poolUsage: { plugins: { used: 3, resetAt: future } } });

    expect(await quotaService.incrementUsage('t', 'plugins', 1)).toMatchObject({ exceeded: false, quota: { limit: 25, used: 3 } });
    expect(await quotaService.decrementUsage('t', 'plugins', 1)).toMatchObject({ applied: true, quota: { used: 3 } });
  });

  // A mid-period downgrade: the account now holds 10, the live period started
  // at 25, so the EFFECTIVE limit — what increments and reads report — is 25.
  // Every refund branch must report that figure, not the raw stored 10.
  it('reports the EFFECTIVE limit on every refund branch, not the raw stored cap', async () => {
    const downgraded = { used: 2, resetAt: future, limitAtPeriodStart: 25 };

    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 'o' }, hasChildren: false });
    findOneAndUpdate.mockResolvedValueOnce({ tier: 'developer', quotas: { plugins: 10 }, usage: { plugins: downgraded } });
    expect(await quotaService.decrementUsage('o', 'plugins', 1))
      .toMatchObject({ applied: true, quota: { limit: 25, used: 2, remaining: 23 } });

    findOneAndUpdate.mockResolvedValueOnce(null);
    findById.mockResolvedValueOnce({ tier: 'developer', quotas: { plugins: 10 }, usage: { plugins: downgraded } });
    expect(await quotaService.decrementUsage('o', 'plugins', 1, { resetAtSnapshot: new Date(0).toISOString() }))
      .toMatchObject({ applied: false, quota: { limit: 25, used: 2 } });

    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 't' }, parentOrgId: 'root', hasChildren: false });
    resolveRootOrgId.mockResolvedValue('root');
    findOneAndUpdate.mockResolvedValueOnce({ tier: 'developer', quotas: { plugins: 10 }, poolUsage: { plugins: downgraded } });
    expect(await quotaService.decrementUsage('t', 'plugins', 1))
      .toMatchObject({ applied: true, rootOrgId: 'root', quota: { limit: 25, used: 2 } });
  });

  it('a pooled refusal against a vanished root is OrgNotFound; a refund against one is null', async () => {
    findOrgWithHierarchy.mockResolvedValue({ self: { _id: 't' }, parentOrgId: 'root', hasChildren: false });
    resolveRootOrgId.mockResolvedValue('root');
    findOneAndUpdate.mockResolvedValue(null);
    findById.mockReturnValue(leanOnce(null));
    await expect(quotaService.incrementUsage('t', 'plugins', 1)).rejects.toThrow('Organization not found: root');
    expect(await quotaService.decrementUsage('t', 'plugins', 1)).toBeNull();
  });
});

describe('admin reset', () => {
  it('zeroes a pool root\'s pooled counter along with its own, atomically', async () => {
    findOneAndUpdate.mockResolvedValue({
      _id: 'root',
      name: 'R',
      slug: 'r',
      tier: 'pro',
      quotas: { plugins: 25 },
      usage: { plugins: { used: 0, resetAt: future } },
      poolUsage: { plugins: { used: 0, resetAt: future } },
    });
    await quotaService.resetUsage('root', 'plugins');
    const [, pipeline] = findOneAndUpdate.mock.calls[0] as [unknown, Array<{ $set: Record<string, any> }>];
    const stage = pipeline[0].$set;
    expect(stage['usage.plugins']).toMatchObject({ used: 0 });
    expect(stage['poolUsage.plugins'].$cond.then).toBe(stage['usage.plugins']);
    expect(findById).not.toHaveBeenCalled();
  });
});
