// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Real-Mongo test for `organizationService.updateAIConfig`: each provider key
 * is its own field, so two admins saving DIFFERENT providers at the same moment
 * must both land — a whole-object read-modify-write let the later save drop the
 * other's key. Gated behind RUN_MONGO_INTEGRATION (skipped by default).
 */

import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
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

  describe('Amazon Bedrock key + region', () => {
    // Built, never literal.
    const bedrockKey = 'ABSK' + 'Qm'.repeat(30);
    const rotatedKey = 'ABSK' + 'Zz'.repeat(30);

    it('round-trips the region beside the encrypted key, to the view and the internal read', async () => {
      const view = await organizationService.updateAIConfig(orgId, {
        'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' },
      });
      expect(view.providers['amazon-bedrock']).toEqual({ configured: true, hint: '***encrypted', region: 'eu-west-1' });
      expect((await organizationService.getAIConfig(orgId)).providers['amazon-bedrock'].region).toBe('eu-west-1');
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock'))
        .resolves.toEqual({ apiKey: bedrockKey, region: 'eu-west-1' });
      const stored = await m.Organization.findById(orgId).select('aiProviderKeys aiProviderRegions').lean();
      expect(stored.aiProviderKeys['amazon-bedrock']).toMatch(/^\{/);
      expect(stored.aiProviderKeys['amazon-bedrock']).not.toContain(bedrockKey);
      expect(stored.aiProviderRegions).toEqual({ 'amazon-bedrock': 'eu-west-1' });
    });

    it('refuses a key without a region, and a short-term key, writing nothing', async () => {
      await expect(organizationService.updateAIConfig(orgId, { 'amazon-bedrock': bedrockKey }))
        .rejects.toThrow('ORG_AI_BEDROCK_REGION_REQUIRED');
      await expect(organizationService.updateAIConfig(orgId, {
        'amazon-bedrock': 'bedrock-api-key-' + 'x'.repeat(40), 'regions': { 'amazon-bedrock': 'eu-west-1' },
      })).rejects.toThrow('ORG_AI_BEDROCK_KEY_SHORT_TERM');
      const stored = await m.Organization.findById(orgId).select('aiProviderKeys aiProviderRegions').lean();
      expect(stored.aiProviderKeys?.['amazon-bedrock']).toBeUndefined();
      expect(stored.aiProviderRegions?.['amazon-bedrock']).toBeUndefined();
    });

    it('keeps the stored region across a key change, and clears it with the key', async () => {
      await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' } });
      await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': rotatedKey });
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock'))
        .resolves.toEqual({ apiKey: rotatedKey, region: 'eu-west-1' });
      const view = await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': null });
      expect(view.providers['amazon-bedrock']).toEqual({ configured: false });
      const stored = await m.Organization.findById(orgId).select('aiProviderRegions').lean();
      expect(stored.aiProviderRegions?.['amazon-bedrock']).toBeUndefined();
    });

    it('refuses a key change whose stored region vanished under it (409)', async () => {
      await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' } });
      const realFindOne = m.Organization.findOne.bind(m.Organization);
      // Read the stored region, then lose it before the write lands.
      const spy = jest.spyOn(m.Organization, 'findOne').mockImplementationOnce((...a: unknown[]) => {
        const q = realFindOne(...a);
        const lean = q.lean.bind(q);
        q.lean = () => lean().then(async (doc: unknown) => {
          await m.Organization.updateOne({ _id: orgId }, { $unset: { 'aiProviderRegions.amazon-bedrock': '' } });
          return doc;
        });
        return q;
      });
      await expect(organizationService.updateAIConfig(orgId, { 'amazon-bedrock': rotatedKey })).rejects.toThrow('ORG_AI_CONFIG_CONFLICT');
      spy.mockRestore();
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock')).resolves.toEqual({ apiKey: bedrockKey });
    });

    it('refuses a region clear when a key + region landed under it (409), keeping the region', async () => {
      const realFindOne = m.Organization.findOne.bind(m.Organization);
      // Read "no key", then a concurrent save stores key + region before the clear lands.
      const spy = jest.spyOn(m.Organization, 'findOne').mockImplementationOnce((...a: unknown[]) => {
        const q = realFindOne(...a);
        const lean = q.lean.bind(q);
        q.lean = () => lean().then(async (doc: unknown) => {
          await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' } });
          return doc;
        });
        return q;
      });
      await expect(organizationService.updateAIConfig(orgId, { regions: { 'amazon-bedrock': null } })).rejects.toThrow('ORG_AI_CONFIG_CONFLICT');
      spy.mockRestore();
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock'))
        .resolves.toEqual({ apiKey: bedrockKey, region: 'eu-west-1' });
    });

    it('rotates the encryption of a Bedrock key with a stored region', async () => {
      const { captureOrgSecrets, reencryptOrgSecrets } = await import('../src/services/secret-reencrypt.js');
      await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' } });
      const before = (await m.Organization.findById(orgId).select('aiProviderKeys').lean()).aiProviderKeys['amazon-bedrock'];

      const counts = await reencryptOrgSecrets(orgId, await captureOrgSecrets(orgId));

      expect(counts).toMatchObject({ aiKeysReencrypted: 1, concurrentlyChanged: [] });
      const after = await m.Organization.findById(orgId).select('aiProviderKeys aiProviderRegions').lean();
      expect(after.aiProviderKeys['amazon-bedrock']).not.toBe(before);
      expect(after.aiProviderRegions).toEqual({ 'amazon-bedrock': 'eu-west-1' });
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock'))
        .resolves.toEqual({ apiKey: bedrockKey, region: 'eu-west-1' });
    });
  });

  it('answers a missing body with the stored view, writing nothing', async () => {
    await organizationService.updateAIConfig(orgId, { anthropic: 'k'.repeat(24) });
    const view = await organizationService.updateAIConfig(orgId, undefined);
    expect(view.providers.anthropic.configured).toBe(true);
    expect(view.aiEnabled).toBe(true);
  });

  it('refuses a soft-deleted org', async () => {
    await m.Organization.updateOne({ _id: orgId }, { $set: { deletedAt: new Date() } });
    await expect(organizationService.updateAIConfig(orgId, { openai: 'sk' })).resolves.toBeNull();
  });
});
