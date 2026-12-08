// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An account moving between FLAT and POOLED mid-period, against a real MongoDB.
 *
 * A root is pooled only while it has a live team. Its last team can be deleted
 * or moved out (platform `moveOrg`) and a new one created inside the same
 * period, and a reservation can be in flight across the moment its first team
 * appears. The pooled counter (`poolUsage.<type>`) must stay the number the cap
 * binds on through every one of those transitions:
 *
 *  - units charged on the FLAT path while a started pool counter exists must
 *    land in it too, or the account re-pools under-counted and overshoots;
 *  - a refund of a reservation taken while flat must land in the root's own
 *    counter (the pool's seed), not be dropped because the pool had no period;
 *  - a flat org with no pool must never grow a `poolUsage` field;
 *  - the at-risk scan must judge a lone root by its own row, like the gate.
 *
 * Gated behind RUN_MONGO_INTEGRATION (skipped locally, REQUIRED on CI).
 */

import { it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { integrationSuite, MONGOD_VERSION } from './helpers/integration-gate.js';

const suite = integrationSuite();

suite('quota pool transitions (real Mongo)', () => {
  let mongod: { getUri: () => string; stop: () => Promise<boolean> };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let mongoose: any, Organization: any, quotaService: any, clearPoolStatusCache: () => void;
  /* eslint-enable @typescript-eslint/no-explicit-any */

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = (await import('mongoose')).default;
    mongod = await MongoMemoryServer.create({ binary: { version: MONGOD_VERSION } });
    process.env.MONGODB_URI = mongod.getUri();
    mongoose.set('strictQuery', true);
    await mongoose.connect(mongod.getUri());
    ({ Organization } = await import('../src/models/organization.js'));
    await Organization.init();
    ({ quotaService } = await import('../src/services/quota-service.js'));
    ({ clearPoolStatusCache } = await import('../src/services/pooled-quota.js'));
  }, 180_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  beforeEach(async () => {
    await Organization.deleteMany({});
    clearPoolStatusCache();
  });

  const DAY = 24 * 3600_000;
  const oid = (id: string) => new mongoose.Types.ObjectId(id);

  async function seedOrg(fields: Record<string, unknown> = {}): Promise<string> {
    const id = new mongoose.Types.ObjectId();
    await Organization.collection.insertOne({
      _id: id, name: `org-${id}`, slug: `o${id}`, tier: 'pro', parentOrgId: null, deletedAt: null, quotas: { pipelines: 100 }, usage: {}, ...fields,
    });
    return id.toHexString();
  }
  const seedTeam = (rootOrgId: string) => seedOrg({ parentOrgId: rootOrgId, quotas: { pipelines: -1 } });
  const raw = (id: string) => Organization.collection.findOne({ _id: oid(id) });

  it('units a root charges while FLAT still count once it pools again (no overshoot after re-pooling)', async () => {
    const root = await seedOrg();
    const teamA = await seedTeam(root);
    expect((await quotaService.incrementUsage(root, 'pipelines', 20)).exceeded).toBe(false);
    expect((await quotaService.incrementUsage(teamA, 'pipelines', 30)).exceeded).toBe(false);
    expect((await raw(root)).poolUsage.pipelines.used).toBe(50);

    // The last team goes: the root is flat and enforced on its own row (20).
    await Organization.collection.updateOne({ _id: oid(teamA) }, { $set: { deletedAt: new Date() } });
    expect((await quotaService.incrementUsage(root, 'pipelines', 40)).exceeded).toBe(false);

    // A new team arrives in the same period: the pool binds again, and the
    // flat-path 40 must be in it — 90 of 100 used, so 45 more cannot fit.
    await seedTeam(root);
    expect((await raw(root)).poolUsage.pipelines.used).toBe(90);
    expect((await quotaService.incrementUsage(root, 'pipelines', 45)).exceeded).toBe(true);
    expect((await quotaService.incrementUsage(root, 'pipelines', 10)).exceeded).toBe(false);
  });

  it('a flat-path refund gives the unit back to a started pool counter too', async () => {
    const root = await seedOrg();
    const team = await seedTeam(root);
    await quotaService.incrementUsage(team, 'pipelines', 30);
    await Organization.collection.updateOne({ _id: oid(team) }, { $set: { deletedAt: new Date() } });

    const reserved = await quotaService.incrementUsage(root, 'pipelines', 10);
    expect((await raw(root)).poolUsage.pipelines.used).toBe(40);
    const refund = await quotaService.decrementUsage(root, 'pipelines', 10, { resetAtSnapshot: reserved.quota.resetAt });
    expect(refund.applied).toBe(true);
    const doc = await raw(root);
    expect(doc.usage.pipelines.used).toBe(0);
    expect(doc.poolUsage.pipelines.used).toBe(30);
  });

  it('a refund of a reservation taken while FLAT lands after the first team appears', async () => {
    const root = await seedOrg();
    const reserved = await quotaService.incrementUsage(root, 'pipelines', 10);
    expect(reserved.exceeded).toBe(false);

    // The account's first team is created while the action is in flight.
    const team = await seedTeam(root);
    const refund = await quotaService.decrementUsage(root, 'pipelines', 10, { resetAtSnapshot: reserved.quota.resetAt });
    expect(refund.applied).toBe(true);
    expect(refund.quota.used).toBe(0);
    expect((await raw(root)).usage.pipelines.used).toBe(0);

    // The pool seeds from the root's own counter: the refunded unit is free.
    expect((await quotaService.incrementUsage(team, 'pipelines', 100)).exceeded).toBe(false);
  });

  it('a flat org that never pooled grows no poolUsage field on increment or refund', async () => {
    const orgId = await seedOrg({ usage: { pipelines: { used: 0, resetAt: new Date(Date.now() + 3 * DAY) } } });
    const reserved = await quotaService.incrementUsage(orgId, 'pipelines', 5);
    await quotaService.decrementUsage(orgId, 'pipelines', 2, { resetAtSnapshot: reserved.quota.resetAt });
    const doc = await raw(orgId);
    expect(doc.usage.pipelines.used).toBe(3);
    expect(doc).not.toHaveProperty('poolUsage');
  });

  it('the at-risk scan judges a root with no live teams by its own row, as the gate does', async () => {
    const resetAt = new Date(Date.now() + 3 * DAY);
    // Stale pooled counter at 95 (a departed team's units); own usage 10.
    const idle = await seedOrg({
      usage: { pipelines: { used: 10, resetAt } },
      poolUsage: { pipelines: { used: 95, resetAt } },
    });
    // The reverse: own usage at 90, the stale pool counter low.
    const busy = await seedOrg({
      usage: { pipelines: { used: 90, resetAt } },
      poolUsage: { pipelines: { used: 5, resetAt } },
    });
    expect((await quotaService.getQuotaStatus(idle, 'pipelines')).used).toBe(10);
    expect((await quotaService.getQuotaStatus(busy, 'pipelines')).used).toBe(90);

    const atRisk = await quotaService.findAtRisk(80, 100);
    const flagged = atRisk.filter((e: { type: string }) => e.type === 'pipelines').map((e: { orgId: string }) => e.orgId);
    expect(flagged).toEqual([busy]);
  });
});
