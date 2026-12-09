// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Real-Mongo (replica set — seat writes are transactional) test for two
 * seat-taking writes racing for the LAST seat of an account.
 *
 * `withSeatGuard` checks capacity, writes, then re-checks inside the same
 * transaction. That re-check alone cannot catch a concurrent writer: a Mongo
 * transaction reads from its own snapshot, so each of two overlapping
 * transactions sees only its OWN new member, both re-checks pass, and both
 * commit — the account ends one seat over its cap (write skew). The guard now
 * writes the account's root org inside the transaction, so two seat-takers
 * conflict on that document; the loser retries against the winner's committed
 * member and is refused.
 *
 * Gated behind RUN_MONGO_INTEGRATION=1 (skipped by default).
 */

import { jest, it, expect, beforeAll, afterAll } from '@jest/globals';
import { integrationSuite } from './helpers/integration-gate.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0000000000000000000000000000000000000000000000000000000000000000';

const MONGOD_VERSION = process.env.MONGOMS_VERSION || '6.0.14';
const suite = integrationSuite();

jest.unstable_mockModule('../src/helpers/audit.js', () => ({ recordAuditEvent: () => undefined, audit: () => undefined }));

suite('seat guard race (real Mongo replica set)', () => {
  let replSet: { getUri: () => string; stop: () => Promise<boolean> };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let mongoose: any, m: any, seats: any, tx: any;
  /* eslint-enable @typescript-eslint/no-explicit-any */

  beforeAll(async () => {
    const { MongoMemoryReplSet } = await import('mongodb-memory-server');
    mongoose = (await import('mongoose')).default;
    replSet = await MongoMemoryReplSet.create({ binary: { version: MONGOD_VERSION }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
    process.env.MONGODB_URI = replSet.getUri();
    await mongoose.connect(process.env.MONGODB_URI);
    m = await import('../src/models/index.js');
    for (const model of [m.User, m.UserOrganization, m.Organization, m.Invitation]) {
      await model.createCollection().catch(() => undefined);
    }
    seats = await import('../src/helpers/seats.js');
    tx = await import('../src/utils/mongo-tx.js');
  }, 180_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (replSet) await replSet.stop();
  });

  it('two concurrent seat-takers for the last seat: exactly one commits', async () => {
    const orgId = new mongoose.Types.ObjectId();
    await m.Organization.collection.insertOne({
      _id: orgId,
      name: 'Seat Race',
      slug: `seat-race-${String(orgId)}`,
      tier: 'developer',
      quotas: { seats: 1 },
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Hold each FIRST attempt's insert until both have reached it, so the two
    // transactions genuinely overlap (bounded, so a retry never waits forever).
    let arrived = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((r) => { release = r; });
    const take = (userId: unknown) => tx.withMongoTransaction((session: unknown) => seats.withSeatGuard(
      { userId, orgId: String(orgId), session, errorCode: 'SEAT_LIMIT' },
      async () => {
        await m.UserOrganization.create([{ userId, organizationId: orgId, role: 'member', isActive: true }], { session });
        arrived += 1;
        if (arrived === 2) release();
        await Promise.race([bothArrived, new Promise((r) => setTimeout(r, 500))]);
      },
    ));

    const results = await Promise.allSettled([
      take(new mongoose.Types.ObjectId()),
      take(new mongoose.Types.ObjectId()),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason.message).toBe('SEAT_LIMIT');
    expect(await m.UserOrganization.countDocuments({ organizationId: orgId, isActive: true })).toBe(1);
  }, 60_000);
});
