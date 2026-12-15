// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org BYOK write rules (services/organization-ai-secrets.ts), Amazon Bedrock
 * especially: a long-term `ABSK…` key only, always stored with a region from
 * api-core's `BEDROCK_BYOK_REGIONS`, and the region cleared with its key.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
const { BEDROCK_BYOK_REGIONS } = actualApiCore;
// The real rule, observed: the org save must run api-core's one Bedrock key check.
const bedrockKeyProblem = jest.fn(actualApiCore.bedrockKeyProblem);
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  AI_KEY_PROVIDER_IDS: actualApiCore.AI_KEY_PROVIDER_IDS,
  AMAZON_BEDROCK_PROVIDER_ID: actualApiCore.AMAZON_BEDROCK_PROVIDER_ID,
  BEDROCK_BYOK_REGIONS,
  isReasonableString: actualApiCore.isReasonableString,
  bedrockKeyProblem,
}));

jest.unstable_mockModule('../src/utils/secret-blob.js', () => ({
  wrapEncrypted: async (pt: string) => `enc(${pt.length})`,
}));

const {
  applyAIProviderKeyUpdates, buildProvidersMap, changedAiProviderFields, changedAiProviderRegions, planAIRegionUpdate,
} = await import('../src/services/organization-ai-secrets.js');
const errors = await import('../src/services/org-errors.js');

const BEDROCK = 'amazon-bedrock';
// Built, never literal: a long-term key is `ABSK` + base64.
const LONG_TERM = 'ABSK' + 'Qm'.repeat(30);
const SHORT_TERM = 'bedrock-api-key-' + 'x'.repeat(40);
const REGION = BEDROCK_BYOK_REGIONS[0]!;
const OTHER_REGION = BEDROCK_BYOK_REGIONS[BEDROCK_BYOK_REGIONS.length - 1]!;

const apply = async (body: Record<string, unknown>) => {
  const keys: Record<string, string | undefined> = {};
  await applyAIProviderKeyUpdates(keys, body, 'org-1');
  return keys;
};

describe('Amazon Bedrock is a BYOK provider', () => {
  it('has a key slot in the view and in the changed-field list', () => {
    expect(buildProvidersMap({})[BEDROCK]).toEqual({ configured: false });
    expect(changedAiProviderFields({ [BEDROCK]: LONG_TERM })).toEqual([BEDROCK]);
  });

  it('reports the region of a configured key, never a region without a key', () => {
    expect(buildProvidersMap({ [BEDROCK]: 'blob' }, { [BEDROCK]: REGION })[BEDROCK])
      .toEqual({ configured: true, hint: '***encrypted', region: REGION });
    expect(buildProvidersMap({}, { [BEDROCK]: REGION })[BEDROCK]).toEqual({ configured: false });
  });
});

describe('Bedrock key format', () => {
  it('stores a long-term ABSK key (encrypted)', async () => {
    expect((await apply({ [BEDROCK]: LONG_TERM }))[BEDROCK]).toBe(`enc(${LONG_TERM.length})`);
  });

  it('refuses a short-term key with its own error', async () => {
    await expect(apply({ [BEDROCK]: SHORT_TERM })).rejects.toThrow(errors.ORG_AI_BEDROCK_KEY_SHORT_TERM);
  });

  it.each([
    ['whitespace-only', '   '],
    ['another provider\'s key', 'sk-' + 'a'.repeat(40)],
    ['a key with whitespace', `${LONG_TERM} `],
    ['a bare prefix', 'ABSK'],
  ])('refuses %s', async (_label, value) => {
    await expect(apply({ [BEDROCK]: value })).rejects.toThrow(errors.ORG_AI_BEDROCK_KEY_INVALID);
  });

  it('runs api-core\'s bedrockKeyProblem, the same check the request body and the model factory run', async () => {
    bedrockKeyProblem.mockClear();
    await apply({ [BEDROCK]: LONG_TERM });
    expect(bedrockKeyProblem).toHaveBeenCalledWith(LONG_TERM);
  });

  it('still clears with null or an empty string', async () => {
    expect(await apply({ [BEDROCK]: null })).toEqual({ [BEDROCK]: undefined });
    expect(await apply({ [BEDROCK]: '' })).toEqual({ [BEDROCK]: undefined });
  });
});

describe('planAIRegionUpdate', () => {
  const none = { [BEDROCK]: { hasKey: false } };
  const stored = { [BEDROCK]: { hasKey: true, region: REGION } };

  it('sets the region given with a new key', () => {
    expect(planAIRegionUpdate({ [BEDROCK]: LONG_TERM, regions: { [BEDROCK]: REGION } }, none))
      .toEqual({ $set: { [`aiProviderRegions.${BEDROCK}`]: REGION }, $unset: {}, guard: {} });
  });

  it('refuses a key with no region given or stored', () => {
    expect(() => planAIRegionUpdate({ [BEDROCK]: LONG_TERM }, none)).toThrow(errors.ORG_AI_BEDROCK_REGION_REQUIRED);
    expect(() => planAIRegionUpdate({ [BEDROCK]: LONG_TERM, regions: { [BEDROCK]: null } }, stored))
      .toThrow(errors.ORG_AI_BEDROCK_REGION_REQUIRED);
  });

  it('keeps the stored region for a key change alone, guarded on it still being there', () => {
    expect(planAIRegionUpdate({ [BEDROCK]: LONG_TERM }, stored))
      .toEqual({ $set: {}, $unset: {}, guard: { [`aiProviderRegions.${BEDROCK}`]: REGION } });
  });

  it('refuses a region outside BEDROCK_BYOK_REGIONS, a global profile and a non-string', () => {
    for (const region of ['mars-north-1', 'global', 7, { r: REGION }]) {
      expect(() => planAIRegionUpdate({ [BEDROCK]: LONG_TERM, regions: { [BEDROCK]: region } }, none))
        .toThrow(errors.ORG_AI_BEDROCK_REGION_INVALID);
    }
  });

  it('refuses regions that are not an object of region-scoped providers', () => {
    expect(() => planAIRegionUpdate({ regions: [REGION] }, none)).toThrow(errors.ORG_AI_REGIONS_INVALID);
    expect(() => planAIRegionUpdate({ regions: 'x' }, none)).toThrow(errors.ORG_AI_REGIONS_INVALID);
    expect(() => planAIRegionUpdate({ regions: { anthropic: REGION } }, none)).toThrow(errors.ORG_AI_REGIONS_INVALID);
  });

  it('changes the region of a stored key, guarded on the key still being there', () => {
    expect(planAIRegionUpdate({ regions: { [BEDROCK]: OTHER_REGION } }, stored)).toEqual({
      $set: { [`aiProviderRegions.${BEDROCK}`]: OTHER_REGION },
      $unset: {},
      guard: { [`aiProviderKeys.${BEDROCK}`]: { $exists: true } },
    });
  });

  it('refuses a region with no key stored or given, and a region set while clearing the key', () => {
    expect(() => planAIRegionUpdate({ regions: { [BEDROCK]: REGION } }, none)).toThrow(errors.ORG_AI_BEDROCK_REGION_WITHOUT_KEY);
    expect(() => planAIRegionUpdate({ [BEDROCK]: null, regions: { [BEDROCK]: REGION } }, stored))
      .toThrow(errors.ORG_AI_BEDROCK_REGION_WITHOUT_KEY);
  });

  it('clears the region with the key, and refuses clearing the region of a key that stays', () => {
    expect(planAIRegionUpdate({ [BEDROCK]: null }, stored))
      .toEqual({ $set: {}, $unset: { [`aiProviderRegions.${BEDROCK}`]: '' }, guard: {} });
    expect(() => planAIRegionUpdate({ regions: { [BEDROCK]: null } }, stored)).toThrow(errors.ORG_AI_BEDROCK_REGION_REQUIRED);
  });

  it('clears an orphan region only while there is still no key, guarded on that', () => {
    // A concurrent save of key + region must not lose its region to this clear.
    expect(planAIRegionUpdate({ regions: { [BEDROCK]: null } }, none)).toEqual({
      $set: {},
      $unset: { [`aiProviderRegions.${BEDROCK}`]: '' },
      guard: { [`aiProviderKeys.${BEDROCK}`]: { $exists: false } },
    });
  });

  it('leaves other providers alone', () => {
    expect(planAIRegionUpdate({ anthropic: 'k', aiEnabled: true }, none)).toEqual({ $set: {}, $unset: {}, guard: {} });
  });
});

describe('a missing body (Express 5 leaves req.body undefined without a JSON content type)', () => {
  it('is an update that changes nothing, not a TypeError', async () => {
    const keys: Record<string, string | undefined> = {};
    await applyAIProviderKeyUpdates(keys, undefined, 'org-1');
    expect(keys).toEqual({});
    expect(planAIRegionUpdate(undefined, { [BEDROCK]: { hasKey: true, region: REGION } })).toEqual({ $set: {}, $unset: {}, guard: {} });
    expect(changedAiProviderFields(undefined)).toEqual([]);
    expect(changedAiProviderRegions(undefined)).toEqual({});
    expect(changedAiProviderFields(null)).toEqual([]);
  });
});

describe('changedAiProviderFields (audit details)', () => {
  it('names only the slots the update writes: a string sets, null or empty clears, any other type is ignored', () => {
    expect(changedAiProviderFields({ anthropic: 'k', openai: null, google: '', xai: 7, [BEDROCK]: { k: 1 } }))
      .toEqual(['anthropic', 'openai', 'google']);
  });
});

describe('changedAiProviderRegions (audit details)', () => {
  it('records a set region, a cleared region and the implicit clear with the key, never the key', () => {
    expect(changedAiProviderRegions({ [BEDROCK]: LONG_TERM, regions: { [BEDROCK]: REGION } })).toEqual({ [BEDROCK]: REGION });
    expect(changedAiProviderRegions({ [BEDROCK]: null })).toEqual({ [BEDROCK]: null });
    expect(changedAiProviderRegions({ [BEDROCK]: LONG_TERM })).toEqual({});
    expect(JSON.stringify(changedAiProviderRegions({ [BEDROCK]: LONG_TERM, regions: { [BEDROCK]: REGION } }))).not.toContain('ABSK');
  });
});

describe('every provider key: no whitespace or control characters, at least 20 characters', () => {
  const good = 'sk-' + 'a'.repeat(30);
  it.each([
    ['a trailing newline', good + '\n'],
    ['a trailing space', good + ' '],
    ['an inner tab', 'sk-' + 'a'.repeat(10) + '\t' + 'a'.repeat(10)],
    ['all spaces', ' '.repeat(30)],
    ['a control character', 'sk-' + 'a'.repeat(20) + '\u0007'],
    ['too short', 'sk-' + 'a'.repeat(10)],
  ])('refuses %s with ORG_AI_KEY_INVALID, storing nothing', async (_label, value) => {
    for (const provider of ['anthropic', 'openai', 'google', 'xai']) {
      const keys: Record<string, string | undefined> = {};
      await expect(applyAIProviderKeyUpdates(keys, { [provider]: value }, 'org1')).rejects.toThrow(errors.ORG_AI_KEY_INVALID);
      expect(keys).toEqual({});
    }
  });

  it('stores a well-formed key', async () => {
    const keys: Record<string, string | undefined> = {};
    await applyAIProviderKeyUpdates(keys, { openai: good }, 'org1');
    expect(keys.openai).toBe(`enc(${good.length})`);
  });
});
