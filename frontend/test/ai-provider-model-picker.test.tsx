// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AiProviderModelPicker (plan v4 §4b, §5):
 *  - the "Platform model" option: labelled "— default", no key field, helper
 *    text naming its backend and model (and the doc-grounded drafting only when
 *    routed via the Ask agent); "— unavailable" and disabled outside its window;
 *  - BYOK providers labelled "Org key" (a Bedrock key with its region) / "key required";
 *  - nothing chosen: the "Choose an AI provider" placeholder and the reason.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { AiProviderModelPicker } from '@/components/ui/AiProviderModelPicker';
import type { UseAIProvidersResult } from '@/hooks/useAIProviders';
import type { AIProviderInfo } from '@/lib/ai-constants';

const ANTHROPIC: AIProviderInfo = { id: 'anthropic', name: 'Anthropic', source: 'org', models: [{ id: 'm1', name: 'M1' }] };
const OPENAI: AIProviderInfo = { id: 'openai', name: 'OpenAI', source: 'none', models: [{ id: 'g1', name: 'G1' }] };

function state(platform: AIProviderInfo | null, over: Partial<UseAIProvidersResult> = {}): UseAIProvidersResult {
  const providers = [...(platform ? [platform] : []), ANTHROPIC, OPENAI];
  const selected = over.selectedProvider ?? platform?.id ?? '';
  const current = providers.find((p) => p.id === selected);
  return {
    providers, loading: false, error: null, aiDisabled: false, platformNotice: null,
    selectedProvider: selected, selectedModel: current?.models[0]?.id ?? '',
    setSelectedProvider: jest.fn<AnyFn>(), setSelectedModel: jest.fn<AnyFn>(),
    currentModels: current?.models ?? [], currentSource: current?.source,
    customApiKey: '', setCustomApiKey: jest.fn<AnyFn>(), showKeyOverride: false, setShowKeyOverride: jest.fn<AnyFn>(),
    providerRegion: '', setProviderRegion: jest.fn<AnyFn>(), regionOptions: [],
    missing: null, ready: true, credentials: {},
    ...over,
  };
}

describe('AiProviderModelPicker: Platform model', () => {
  it('via the Ask agent: "Platform model — default", doc-grounded helper text, no key field', () => {
    render(<AiProviderModelPicker ai={state({ id: 'ask-agent', name: 'Platform model', source: 'platform', backend: 'bedrock', models: [{ id: 'platform-bedrock|us.anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' }] })} />);
    expect(screen.getByRole('option', { name: 'Platform model — default' })).toBeInTheDocument();
    expect(screen.getByText(/Runs on this platform's own model \(Amazon Bedrock · Claude Haiku 5\.5\) — no key needed\./)).toHaveTextContent(/docs/);
    expect(screen.queryByLabelText(/API key/)).not.toBeInTheDocument();
  });

  it('direct, self-hosted: helper text without the docs mention, no key field', () => {
    render(<AiProviderModelPicker ai={state({ id: 'openai-compatible', name: 'Platform model', source: 'platform', backend: 'self-hosted', models: [{ id: 'qwen', name: 'Qwen' }] })} />);
    expect(screen.getByText(/own model \(self-hosted · Qwen\)/)).not.toHaveTextContent(/docs/);
    expect(screen.queryByLabelText(/API key/)).not.toBeInTheDocument();
  });

  it('outside its window: a disabled "— unavailable" option, the placeholder and the reason', () => {
    const platform: AIProviderInfo = { id: 'platform-bedrock', name: 'Platform model', source: 'platform', backend: 'bedrock', unavailable: 'Off until 07:45', models: [{ id: 'x', name: 'X' }] };
    render(<AiProviderModelPicker ai={state(platform, { selectedProvider: '', platformNotice: 'Off until 07:45', missing: 'Choose an AI provider.', ready: false })} />);
    const provider = screen.getByLabelText('Provider');
    expect(within(provider).getByRole('option', { name: 'Platform model — unavailable' })).toBeDisabled();
    expect(within(provider).getByRole('option', { name: 'Choose an AI provider' })).toBeInTheDocument();
    expect(provider).toHaveValue('');
    expect(screen.getByText('Off until 07:45')).toBeInTheDocument();
  });
});

describe('AiProviderModelPicker: BYOK providers', () => {
  it('labels them "Org key" / "key required"', () => {
    render(<AiProviderModelPicker ai={state(null, { selectedProvider: 'anthropic' })} />);
    expect(screen.getByRole('option', { name: 'Anthropic — Org key' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'OpenAI — key required' })).toBeInTheDocument();
  });

  it('an org-saved key: says it is used, and offers a different key on request', () => {
    render(<AiProviderModelPicker ai={state(null, { selectedProvider: 'anthropic' })} />);
    expect(screen.getByText("Uses your organization's saved Anthropic key.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use a different API key/ })).toBeInTheDocument();
    expect(screen.queryByLabelText('API key for Anthropic')).not.toBeInTheDocument();
  });

  it('no org key: the key field is shown at once, and what is missing is said', () => {
    render(<AiProviderModelPicker ai={state(null, { selectedProvider: 'openai', missing: 'Enter an API key for OpenAI.', ready: false })} />);
    expect(screen.getByLabelText('API key for OpenAI')).toBeInTheDocument();
    expect(screen.getByText('Enter an API key for OpenAI.')).toBeInTheDocument();
  });

  it('Amazon Bedrock: a Region select from the model\'s regions beside the key', () => {
    const bedrock: AIProviderInfo = { id: 'amazon-bedrock', name: 'Amazon Bedrock', source: 'none', models: [{ id: 'anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' }] };
    const ai = state(null, { selectedProvider: 'amazon-bedrock', regionOptions: ['eu-west-1', 'us-east-1'] });
    render(<AiProviderModelPicker ai={{ ...ai, providers: [...ai.providers, bedrock], currentModels: bedrock.models, currentSource: 'none', selectedModel: bedrock.models[0]!.id }} />);
    expect(screen.getByLabelText('API key for Amazon Bedrock')).toHaveAttribute('placeholder', 'Long-term key (ABSK…)');
    const region = screen.getByLabelText('Region for Amazon Bedrock') as HTMLSelectElement;
    expect(Array.from(region.options).map((o) => o.value)).toEqual(['', 'eu-west-1', 'us-east-1']);
  });
});
