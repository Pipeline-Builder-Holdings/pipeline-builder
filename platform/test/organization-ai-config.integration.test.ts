// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Real-Mongo test for `organizationService.updateAIConfig`: each provider key
 * is its own field, so two admins saving DIFFERENT providers at the same moment
 * must both land — a whole-object read-modify-write let the later save drop the
 * other's key. Gated behind RUN_MONGO_INTEGRATION (skipped by default).
 */

import { it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { integrationSuite } from './helpers/integration-gate.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0000000000000000000000000000000000000000000000000000000000000000';
process.env.JWT_SECRET ||= 'test-only-jwt-secret';

const MONGOD_VERSION = process.env.MONGOMS_VERSION || '6.0.14';
const suite = integrationSuite();

suite('organization AI config (real Mongo)', () => {
  let mongod: { getUri: () => string; stop: () => Promise<boolean> };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let mongoose: any, m: any, organizationService: any;
  /* eslint-enable @typescript-eslint/no-explicit-any */
  let orgId: string;

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = (await import('mongoose')).default;
    mongod = await MongoMemoryServer.create({ binary: { version: MONGOD_VERSION } });
    process.env.MONGODB_URI = mongod.getUri();
    await mongoose.connect(process.env.MONGODB_URI);
    m = await import('../src/models/index.js');
    ({ organizationService } = await import('../src/services/organization-service.js'));
  }, 180_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  beforeEach(async () => {
    await m.Organization.deleteMany({});
    const org = await m.Organization.create({ name: 'Acme', owner: new mongoose.Types.ObjectId(), tier: 'pro' });
    orgId = String(org._id);
  });

  it('concurrent saves of different provider keys both land', async () => {
    await Promise.all([
      organizationService.updateAIConfig(orgId, { openai: 'sk-openai-key' }),
      organizationService.updateAIConfig(orgId, { anthropic: 'sk-ant-key' }),
    ]);
    const view = await organizationService.getAIConfig(orgId);
    expect(view.providers.openai.configured).toBe(true);
    expect(view.providers.anthropic.configured).toBe(true);
  });

  it('clears one key and keeps the rest; toggles aiEnabled', async () => {
    await organizationService.updateAIConfig(orgId, { openai: 'sk-openai-key', anthropic: 'sk-ant-key' });
    const view = await organizationService.updateAIConfig(orgId, { openai: null, aiEnabled: false });
    expect(view).toEqual(expect.objectContaining({ aiEnabled: false }));
    expect(view.providers.openai.configured).toBe(false);
    expect(view.providers.anthropic.configured).toBe(true);
    const stored = await m.Organization.findById(orgId).select('aiProviderKeys').lean();
    expect(stored.aiProviderKeys.anthropic).toMatch(/^\{/);
    expect(stored.aiProviderKeys.openai).toBeUndefined();
  });

  it('refuses a soft-deleted org', async () => {
    await m.Organization.updateOne({ _id: orgId }, { $set: { deletedAt: new Date() } });
    await expect(organizationService.updateAIConfig(orgId, { openai: 'sk' })).resolves.toBeNull();
  });
});
