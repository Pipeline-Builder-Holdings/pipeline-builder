// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Real-Mongo integration test for the domain-join MODEL INDEXES — the
 * security-critical invariants that unit tests (mocked models) can't exercise:
 *
 *   1. Uniqueness is enforced only among VERIFIED domains (partial unique index),
 *      so an unverified registration can't squat the global namespace.
 *   2. Once a domain is verified for one org, no other org can verify it.
 *   3. A single org can't register the same domain twice.
 *
 * Gated behind RUN_MONGO_INTEGRATION=1 (skipped by default) — mirrors
 * organization-id-storage.integration.test.ts.
 */

import { it, expect, beforeAll, afterAll } from '@jest/globals';
import { integrationSuite } from './helpers/integration-gate.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0000000000000000000000000000000000000000000000000000000000000000';
process.env.JWT_SECRET ||= 'test-only-jwt-secret';

const MONGOD_VERSION = process.env.MONGOMS_VERSION || '6.0.14';
const suite = integrationSuite();

suite('OrgDomain indexes (real Mongo)', () => {
  let mongod: { getUri: () => string; stop: () => Promise<boolean> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mongoose: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let OrgDomain: any, Organization: any, orgDomainService: any;

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const mongooseMod = await import('mongoose');
    mongoose = mongooseMod.default;
    mongod = await MongoMemoryServer.create({ binary: { version: MONGOD_VERSION } });
    const uri = mongod.getUri();
    process.env.MONGODB_URI = uri;
    await mongoose.connect(uri);
    ({ OrgDomain, Organization } = await import('../src/models/index.js'));
    ({ orgDomainService } = await import('../src/services/org-domain-service.js'));
    // Indexes are built lazily; force them so the unique constraints are live.
    await OrgDomain.syncIndexes();
  }, 120_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  const base = (over: Record<string, unknown>) => ({ domain: 'acme.com', verificationToken: 't', createdBy: 'u1', ...over });
  const ORG_A = '650000000000000000000a01';
  const ORG_B = '650000000000000000000a02';
  const ORG_C = '650000000000000000000a03';

  it('allows two DIFFERENT orgs to hold the same UNVERIFIED domain', async () => {
    await OrgDomain.create(base({ organizationId: ORG_A, verified: false }));
    await expect(OrgDomain.create(base({ organizationId: ORG_B, verified: false }))).resolves.toBeTruthy();
  });

  it('rejects a SECOND org verifying a domain another org already verified', async () => {
    await OrgDomain.create(base({ domain: 'beta.com', organizationId: ORG_A, verified: true }));
    await expect(OrgDomain.create(base({ domain: 'beta.com', organizationId: ORG_B, verified: true })))
      .rejects.toThrow(/duplicate key|E11000/i);
  });

  /** Un-verify the domain (as the re-verification sweep does) right after the NEXT `OrgDomain.findOne` read. */
  function unverifyAfterNextRead(domainId: string): () => void {
    const original = OrgDomain.findOne;
    let fired = false;
    OrgDomain.findOne = function (this: unknown, ...a: unknown[]) {
      const q = original.apply(this, a);
      const exec = q.exec.bind(q);
      q.exec = async (...e: unknown[]) => {
        const doc = await exec(...e);
        if (!fired) {
          fired = true;
          await OrgDomain.updateOne({ _id: domainId }, { $set: { verified: false, autoJoin: 'off', sharedWithTeams: false } });
        }
        return doc;
      };
      return q;
    };
    return () => { OrgDomain.findOne = original; };
  }

  it('a mode change RACING an un-verification never re-opens discovery on an unverified domain', async () => {
    const org = await Organization.create({ name: 'Delta', owner: new mongoose.Types.ObjectId(), tier: 'team' });
    const doc = await OrgDomain.create(base({ domain: 'delta.com', organizationId: org._id, verified: true }));
    const restore = unverifyAfterNextRead(String(doc._id));
    try {
      await expect(orgDomainService.setDomainMode(String(org._id), String(doc._id), 'auto')).rejects.toThrow('DOMAIN_NOT_VERIFIED');
    } finally {
      restore();
    }
    const after = await OrgDomain.findById(doc._id).lean();
    expect(after).toMatchObject({ verified: false, autoJoin: 'off' });
  });

  it('turning sharing on RACING an un-verification never shares an unverified domain', async () => {
    const org = await Organization.create({ name: 'Echo', owner: new mongoose.Types.ObjectId(), tier: 'team' });
    const doc = await OrgDomain.create(base({ domain: 'echo.com', organizationId: org._id, verified: true }));
    const restore = unverifyAfterNextRead(String(doc._id));
    try {
      await expect(orgDomainService.setDomainSharing(String(org._id), String(doc._id), true)).rejects.toThrow('DOMAIN_SHARE_UNVERIFIED');
    } finally {
      restore();
    }
    const after = await OrgDomain.findById(doc._id).lean();
    expect(after).toMatchObject({ verified: false, sharedWithTeams: false });
  });

  it('rejects the SAME org registering a domain twice', async () => {
    await OrgDomain.create(base({ domain: 'gamma.com', organizationId: ORG_C, verified: false }));
    await expect(OrgDomain.create(base({ domain: 'gamma.com', organizationId: ORG_C, verified: false })))
      .rejects.toThrow(/duplicate key|E11000/i);
  });
});
