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

// Built, never literal.
const OPENAI_KEY = 'sk-openai-' + 'o'.repeat(24);
const ANT_KEY = 'sk-ant-' + 'a'.repeat(24);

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
      organizationService.updateAIConfig(orgId, { openai: OPENAI_KEY }),
      organizationService.updateAIConfig(orgId, { anthropic: ANT_KEY }),
    ]);
    const view = await organizationService.getAIConfig(orgId);
    expect(view.providers.openai.configured).toBe(true);
    expect(view.providers.anthropic.configured).toBe(true);
  });

  it('clears one key and keeps the rest; toggles aiEnabled', async () => {
    await organizationService.updateAIConfig(orgId, { openai: OPENAI_KEY, anthropic: ANT_KEY });
    const { view } = await organizationService.updateAIConfig(orgId, { openai: null, aiEnabled: false });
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
      const { view } = await organizationService.updateAIConfig(orgId, {
        'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' },
      });
      expect(view.providers['amazon-bedrock']).toEqual(expect.objectContaining({ configured: true, hint: '***encrypted', region: 'eu-west-1', readable: true }));
      expect((await organizationService.getAIConfig(orgId)).providers['amazon-bedrock'].region).toBe('eu-west-1');
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock'))
        .resolves.toEqual({ apiKey: bedrockKey, region: 'eu-west-1', sourceOrgId: orgId });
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
        .resolves.toEqual({ apiKey: rotatedKey, region: 'eu-west-1', sourceOrgId: orgId });
      const { view } = await organizationService.updateAIConfig(orgId, { 'amazon-bedrock': null });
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
      await expect(organizationService.readAIProviderKey(orgId, 'amazon-bedrock')).resolves.toEqual({ apiKey: bedrockKey, sourceOrgId: orgId });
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
        .resolves.toEqual({ apiKey: bedrockKey, region: 'eu-west-1', sourceOrgId: orgId });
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
        .resolves.toEqual({ apiKey: bedrockKey, region: 'eu-west-1', sourceOrgId: orgId });
    });
  });

  it('answers a missing body with the stored view, writing nothing', async () => {
    await organizationService.updateAIConfig(orgId, { anthropic: 'k'.repeat(24) });
    const { view } = await organizationService.updateAIConfig(orgId, undefined);
    expect(view.providers.anthropic.configured).toBe(true);
    expect(view.aiEnabled).toBe(true);
  });

  it('refuses a soft-deleted org', async () => {
    await m.Organization.updateOne({ _id: orgId }, { $set: { deletedAt: new Date() } });
    await expect(organizationService.updateAIConfig(orgId, { openai: OPENAI_KEY })).resolves.toBeNull();
  });

  describe('the org-to-team hierarchy (PLAT-1)', () => {
    let teamId: string;
    beforeEach(async () => {
      const team = await m.Organization.create({ name: 'Acme Team', owner: new mongoose.Types.ObjectId(), tier: 'pro', parentOrgId: orgId });
      teamId = String(team._id);
    });

    it('a parent turning AI off turns it off for its teams, and a team cannot turn it back on', async () => {
      await organizationService.updateAIConfig(orgId, { aiEnabled: false });
      expect(await organizationService.getAIAccess(teamId)).toEqual({ aiEnabled: false, providers: [] });
      const view = await organizationService.getAIConfig(teamId);
      expect(view.aiEnabled).toBe(false);
      expect(view.inherited.aiDisabledBy).toBe(orgId);
      await expect(organizationService.updateAIConfig(teamId, { aiEnabled: true })).rejects.toThrow('ORG_AI_DISABLED_BY_PARENT');
      // Turning it off on the team is always allowed.
      await expect(organizationService.updateAIConfig(teamId, { aiEnabled: false })).resolves.toBeTruthy();
    });

    it('a team uses its parent\'s key, decrypted with the parent\'s org id', async () => {
      await organizationService.updateAIConfig(orgId, { anthropic: ANT_KEY });
      expect(await organizationService.getAIAccess(teamId)).toEqual({ aiEnabled: true, providers: ['anthropic'] });
      await expect(organizationService.readAIProviderKey(teamId, 'anthropic')).resolves.toEqual({ apiKey: ANT_KEY, sourceOrgId: orgId });
      const view = await organizationService.getAIConfig(teamId);
      expect(view.providers.anthropic.configured).toBe(false);
      expect(view.inherited.providers).toEqual({ anthropic: { fromOrgId: orgId } });
    });

    it('a team\'s own key overrides the parent\'s', async () => {
      const teamKey = 'sk-ant-team-' + 't'.repeat(24);
      await organizationService.updateAIConfig(orgId, { anthropic: ANT_KEY });
      await organizationService.updateAIConfig(teamId, { anthropic: teamKey });
      await expect(organizationService.readAIProviderKey(teamId, 'anthropic')).resolves.toEqual({ apiKey: teamKey, sourceOrgId: teamId });
      expect((await organizationService.getAIConfig(teamId)).inherited.providers).toEqual({});
    });
  });

  it('a key that does not decrypt is reported unreadable, never a bare failure (PLAT-4)', async () => {
    await organizationService.updateAIConfig(orgId, { openai: OPENAI_KEY });
    await m.Organization.updateOne({ _id: orgId }, { $set: { 'aiProviderKeys.openai': '{"v":1,"broken":true}' } });
    await expect(organizationService.readAIProviderKey(orgId, 'openai')).rejects.toMatchObject({ message: 'ORG_AI_KEY_UNREADABLE', sourceOrgId: orgId });
    expect((await organizationService.getAIConfig(orgId)).providers.openai).toEqual(expect.objectContaining({ configured: true, readable: false }));
  });

  it('returns the switch before and after from the write itself (PLAT-10)', async () => {
    const first = await organizationService.updateAIConfig(orgId, { aiEnabled: false });
    expect(first.aiSwitch).toEqual({ before: true, after: false });
    const second = await organizationService.updateAIConfig(orgId, { openai: OPENAI_KEY });
    expect(second.aiSwitch).toEqual({ before: false, after: false });
  });

  it('records when a key was set, by whom, and when it was last read (PLAT-11)', async () => {
    const actor = String(new mongoose.Types.ObjectId());
    const t0 = Date.now();
    await organizationService.updateAIConfig(orgId, { openai: OPENAI_KEY }, actor);
    let row = (await organizationService.getAIConfig(orgId)).providers.openai;
    expect(row.setBy).toBe(actor);
    expect(new Date(row.setAt).getTime()).toBeGreaterThanOrEqual(t0 - 1000);
    expect(row.lastReadAt).toBeUndefined();

    await organizationService.readAIProviderKey(orgId, 'openai');
    row = (await organizationService.getAIConfig(orgId)).providers.openai;
    const firstRead = new Date(row.lastReadAt).getTime();
    expect(firstRead).toBeGreaterThanOrEqual(t0 - 1000);

    // Throttled: a second read inside the hour writes nothing.
    const spy = jest.spyOn(m.Organization, 'updateOne');
    await organizationService.readAIProviderKey(orgId, 'openai');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    // Clearing the key clears its record.
    await organizationService.updateAIConfig(orgId, { openai: null }, actor);
    expect((await organizationService.getAIConfig(orgId)).providers.openai).toEqual({ configured: false });
  });
});
