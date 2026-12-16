// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Org-aware selection: a request naming NO provider is the Platform
 * model's (or a 409 when it is unavailable) — never an org's saved key, picked
 * implicitly. A NAMED provider uses the request's key, else the org's saved key
 * (with its saved region for Amazon Bedrock), with no silent downgrade.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const createModelWithKey = jest.fn((provider: string, modelId: string, _key: string, _region?: string) => ({ provider, modelId }));
const resolveModelSelection = jest.fn((sel: { provider?: string; model?: string; apiKey?: string; region?: string }, _now?: Date) => ({
  model: {}, provider: sel.provider ?? 'platform-bedrock', modelId: 'm', keySource: sel.apiKey ? 'request' : 'platform',
}));
jest.unstable_mockModule('../src/provider-registry.js', () => ({
  createModelWithKey,
  resolveModelSelection,
}));

const { resolveOrgModelSelection } = await import('../src/org-selection.js');
const { AIDisabledError, AIConfigurationError, AIProviderRequiredError } = await import('@pipeline-builder/api-core');

const enabled = (providers: string[]) => async () => ({ aiEnabled: true, providers });
const orgKey = (apiKey = 'org-key', region?: string) => jest.fn(async () => (region ? { apiKey, region } : { apiKey }));

describe('resolveOrgModelSelection', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('refuses an org that switched AI off', async () => {
    await expect(resolveOrgModelSelection({ orgId: 'o' }, { assertEnabled: async () => { throw new AIDisabledError(); } }))
      .rejects.toBeInstanceOf(AIDisabledError);
  });

  it('a bring-your-own key wins over the org key, and carries its region', async () => {
    const fetchKey = orgKey();
    const r = await resolveOrgModelSelection(
      { orgId: 'o', provider: 'amazon-bedrock', apiKey: 'byo', region: 'eu-west-1' },
      { assertEnabled: enabled(['amazon-bedrock']), fetchKey },
    );
    expect(r.keySource).toBe('request');
    expect(resolveModelSelection).toHaveBeenCalledWith({ provider: 'amazon-bedrock', model: undefined, apiKey: 'byo', region: 'eu-west-1' }, undefined);
    expect(fetchKey).not.toHaveBeenCalled();
  });

  it('refuses a bring-your-own key with no provider', async () => {
    await expect(resolveOrgModelSelection({ orgId: 'o', apiKey: 'byo' }, { assertEnabled: enabled(['anthropic']) }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(resolveModelSelection).not.toHaveBeenCalled();
  });

  it('NO provider named → the Platform model, even when the org has saved keys', async () => {
    const fetchKey = orgKey();
    const now = new Date('2026-12-14T15:00:00Z');
    const r = await resolveOrgModelSelection({ orgId: 'o' }, { assertEnabled: enabled(['anthropic', 'openai']), fetchKey }, now);
    expect(r).toMatchObject({ provider: 'platform-bedrock', keySource: 'platform' });
    expect(resolveModelSelection).toHaveBeenCalledWith({}, now);
    expect(fetchKey).not.toHaveBeenCalled();
    expect(createModelWithKey).not.toHaveBeenCalled();
  });

  it('NO provider named while the Platform model is unavailable → its 409, never an org key', async () => {
    resolveModelSelection.mockImplementationOnce(() => { throw new AIProviderRequiredError('This platform has no model of its own — choose an AI provider and key.'); });
    const fetchKey = orgKey();
    await expect(resolveOrgModelSelection({ orgId: 'o' }, { assertEnabled: enabled(['anthropic']), fetchKey }))
      .rejects.toMatchObject({ statusCode: 409, code: 'AI_PROVIDER_REQUIRED' });
    expect(fetchKey).not.toHaveBeenCalled();
  });

  it('a NAMED provider with an org key uses it', async () => {
    const fetchKey = orgKey();
    const named = await resolveOrgModelSelection({ orgId: 'o', provider: 'anthropic' }, { assertEnabled: enabled(['openai', 'anthropic']), fetchKey });
    expect(named).toMatchObject({ provider: 'anthropic', modelId: 'claude-sonnet-5-5', keySource: 'org' });
    expect(createModelWithKey).toHaveBeenCalledWith('anthropic', 'claude-sonnet-5-5', 'org-key', undefined);
  });

  it('an org Amazon Bedrock key is ALWAYS called in the org\'s saved region: a request cannot move it (data residency)', async () => {
    const fetchKey = orgKey('absk', 'eu-west-1');
    const saved = await resolveOrgModelSelection({ orgId: 'o', provider: 'amazon-bedrock' }, { assertEnabled: enabled(['amazon-bedrock']), fetchKey });
    expect(saved).toMatchObject({ provider: 'amazon-bedrock', modelId: 'anthropic.claude-haiku-5-5', keySource: 'org' });
    expect(createModelWithKey).toHaveBeenLastCalledWith('amazon-bedrock', 'anthropic.claude-haiku-5-5', 'absk', 'eu-west-1');
    await resolveOrgModelSelection({ orgId: 'o', provider: 'amazon-bedrock', region: 'us-east-1' }, { assertEnabled: enabled(['amazon-bedrock']), fetchKey });
    expect(createModelWithKey).toHaveBeenLastCalledWith('amazon-bedrock', 'anthropic.claude-haiku-5-5', 'absk', 'eu-west-1');
  });

  it('FAILS when the org key cannot be loaded — never falls back to the Platform model', async () => {
    const fetchKey = jest.fn(async () => { throw new AIConfigurationError('could not be loaded'); });
    await expect(resolveOrgModelSelection({ orgId: 'o', provider: 'anthropic' }, { assertEnabled: enabled(['anthropic']), fetchKey }))
      .rejects.toThrow('could not be loaded');
    expect(resolveModelSelection).not.toHaveBeenCalled();
  });

  it('a named provider the org holds no key for goes to the registry (which asks for a key)', async () => {
    const fetchKey = orgKey();
    await resolveOrgModelSelection({ orgId: 'o', provider: 'openai' }, { assertEnabled: enabled(['anthropic']), fetchKey });
    expect(resolveModelSelection).toHaveBeenCalledWith({ provider: 'openai', model: undefined, region: undefined }, undefined);
    expect(fetchKey).not.toHaveBeenCalled();
  });

  it('a named Platform model provider is never served on an org key', async () => {
    const fetchKey = orgKey();
    await resolveOrgModelSelection({ orgId: 'o', provider: 'platform-bedrock' }, { assertEnabled: enabled(['platform-bedrock']), fetchKey });
    expect(resolveModelSelection).toHaveBeenCalledWith({ provider: 'platform-bedrock', model: undefined, region: undefined }, undefined);
    expect(fetchKey).not.toHaveBeenCalled();
  });

  it('refuses a model without a provider', async () => {
    await expect(resolveOrgModelSelection({ orgId: 'o', model: 'x' }, { assertEnabled: enabled([]) })).rejects.toThrow('without a `provider`');
  });

  it('keeps an explicitly requested model on the org key', async () => {
    const r = await resolveOrgModelSelection({ orgId: 'o', provider: 'anthropic', model: 'claude-opus-5-5' }, { assertEnabled: enabled(['anthropic']), fetchKey: orgKey('k') });
    expect(r.modelId).toBe('claude-opus-5-5');
  });
});
