// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which providers take a per-request API key (plan v4 §1, §3). Every BYOK
 * provider does — Amazon Bedrock included (a long-term key plus a region). The
 * Platform model (`platform-bedrock` on the deployment's role, or the
 * self-hosted `openai-compatible`) and the Ask agent route never do: a key typed
 * there would either be ignored or be forwarded to an endpoint nobody chose for it.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { act, renderHook, waitFor } from '@testing-library/react';
import { acceptsApiKey, getProviderSourceLabel } from '../src/lib/ai-constants';
import { platformAvailable } from './helpers/aiProviderFixtures';

const getOrgAIConfig = jest.fn(async () => ({ success: true, data: { providers: {} } }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getOrgAIConfig: () => getOrgAIConfig(), getAskProviders: async () => null, getAskAvailability: async () => null },
}));

import { useAIProviders } from '../src/hooks/useAIProviders';

describe('acceptsApiKey', () => {
  it('is true for every BYOK provider, Amazon Bedrock included; false for the Platform model and the agent route', () => {
    for (const id of ['anthropic', 'openai', 'google', 'xai', 'amazon-bedrock']) expect(acceptsApiKey(id)).toBe(true);
    expect(acceptsApiKey('platform-bedrock')).toBe(false);
    expect(acceptsApiKey('openai-compatible')).toBe(false);
    expect(acceptsApiKey('ask-agent')).toBe(false);
    expect(acceptsApiKey('')).toBe(false);
  });

  it('labels the Platform model "default" and BYOK providers "Org key" (a Bedrock key with its region) / "key required"', () => {
    expect(getProviderSourceLabel({ id: 'platform-bedrock', name: 'Platform model', source: 'platform', models: [] })).toBe('default');
    expect(getProviderSourceLabel({ id: 'platform-bedrock', name: 'Platform model', source: 'platform', models: [], unavailable: 'off' })).toBe('unavailable');
    expect(getProviderSourceLabel({ id: 'amazon-bedrock', name: 'Amazon Bedrock', source: 'none', models: [] })).toBe('key required');
    expect(getProviderSourceLabel({ id: 'anthropic', name: 'Anthropic', source: 'org', models: [] })).toBe('Org key');
    expect(getProviderSourceLabel({ id: 'amazon-bedrock', name: 'Amazon Bedrock', source: 'org', orgRegion: 'us-east-1', models: [] })).toBe('Org key · us-east-1');
  });
});

describe('useAIProviders', () => {
  it('drops a typed key when switching to the Platform model, and never forwards it there', async () => {
    const { result } = renderHook(() => useAIProviders(async () => platformAvailable() as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('platform-bedrock'));
    act(() => { result.current.setSelectedProvider('anthropic'); });
    act(() => { result.current.setCustomApiKey('k'.repeat(24)); });
    expect(result.current.credentials).toEqual({ apiKey: 'k'.repeat(24) });
    act(() => { result.current.setSelectedProvider('platform-bedrock'); });
    expect(result.current.customApiKey).toBe('');
    expect(result.current.showKeyOverride).toBe(false);
    expect(result.current.credentials).toEqual({});
  });

  it('never forwards a key typed for one vendor to another', async () => {
    const { result } = renderHook(() => useAIProviders(async () => platformAvailable() as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('anthropic'); });
    act(() => { result.current.setCustomApiKey('k'.repeat(24)); });
    act(() => { result.current.setSelectedProvider('openai'); });
    expect(result.current.credentials).toEqual({});
    expect(result.current.ready).toBe(false);
  });
});
