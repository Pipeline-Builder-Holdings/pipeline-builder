// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * F2: which providers take a per-request API key. Amazon Bedrock authenticates
 * with the platform's AWS role and the self-hosted model with the operator's
 * own endpoint, so neither may be offered a key field — a key typed there
 * would either be ignored or be forwarded to an endpoint nobody chose for it.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { act, render, renderHook, screen } from '@testing-library/react';
import type { UseAIProvidersResult } from '../src/hooks/useAIProviders';
import { AiProviderModelPicker } from '../src/components/ui/AiProviderModelPicker';
import { acceptsApiKey, getProviderSourceLabel } from '../src/lib/ai-constants';

const getOrgAIConfig = jest.fn(async () => ({ success: true, data: { providers: {} } }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getOrgAIConfig: () => getOrgAIConfig(), getAskProviders: async () => null, getAskAvailability: async () => null },
}));

import { useAIProviders } from '../src/hooks/useAIProviders';

describe('acceptsApiKey', () => {
  it('is false for keyless and self-hosted providers, true for key-based ones', () => {
    expect(acceptsApiKey('anthropic')).toBe(true);
    expect(acceptsApiKey('openai')).toBe(true);
    expect(acceptsApiKey('amazon-bedrock')).toBe(false);
    expect(acceptsApiKey('openai-compatible')).toBe(false);
    expect(acceptsApiKey('ask-agent')).toBe(false);
    expect(acceptsApiKey('')).toBe(false);
  });

  it('an unconfigured keyless provider is not labelled "API key required"', () => {
    expect(getProviderSourceLabel({ id: 'amazon-bedrock', name: 'Amazon Bedrock', source: 'none', models: [] })).toBe('not configured');
    expect(getProviderSourceLabel({ id: 'anthropic', name: 'Anthropic', source: 'none', models: [] })).toBe('API key required');
  });
});

function pickerState(over: Partial<UseAIProvidersResult>): UseAIProvidersResult {
  return {
    providers: [{ id: 'amazon-bedrock', name: 'Amazon Bedrock', source: 'server', models: [{ id: 'm', name: 'M' }] }],
    loading: false, error: null, hasConfiguredProvider: true, aiDisabled: false, localModelUnavailable: null,
    selectedProvider: 'amazon-bedrock', selectedModel: 'm', setSelectedProvider: () => {}, setSelectedModel: () => {},
    currentModels: [{ id: 'm', name: 'M' }], currentSource: 'server',
    customApiKey: '', setCustomApiKey: () => {}, showKeyOverride: true, setShowKeyOverride: () => {},
    ...over,
  };
}

describe('AiProviderModelPicker', () => {
  it('hides the key field for Bedrock and says why', () => {
    render(<AiProviderModelPicker ai={pickerState({})} />);
    expect(screen.getByText(/Uses the platform's AWS role — no key/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /API key/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/API key/)).not.toBeInTheDocument();
  });

  it('hides the key field for the self-hosted provider', () => {
    render(<AiProviderModelPicker ai={pickerState({
      providers: [{ id: 'openai-compatible', name: 'Local', source: 'server', models: [{ id: 'm', name: 'M' }] }],
      selectedProvider: 'openai-compatible',
    })} />);
    expect(screen.getByText(/self-hosted model — no key/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/API key/)).not.toBeInTheDocument();
  });
});

describe('useAIProviders', () => {
  it('drops a typed key when switching to a provider that takes none', async () => {
    const fetchServer = async () => ({ success: true, data: { providers: [
      { id: 'anthropic', name: 'Anthropic', models: [{ id: 'a', name: 'A' }] },
      { id: 'amazon-bedrock', name: 'Amazon Bedrock', models: [{ id: 'b', name: 'B' }] },
    ] } });
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await act(async () => { await Promise.resolve(); });
    act(() => { result.current.setSelectedProvider('anthropic'); result.current.setCustomApiKey('k'.repeat(24)); });
    await act(async () => { await Promise.resolve(); });
    act(() => { result.current.setSelectedProvider('amazon-bedrock'); });
    expect(result.current.customApiKey).toBe('');
    expect(result.current.showKeyOverride).toBe(false);
  });
});
