// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The default-selection rule, on the AI create pickers:
 *
 *  - a key the organization saved: that provider is preselected (and listed
 *    first), whatever the Platform model's window;
 *  - otherwise, the Platform model AVAILABLE (`default` non-null): it is preselected;
 *  - the Platform model disabled or outside its window (`default` null): nothing
 *    is preselected ("Choose an AI provider"), the window's message is shown, and
 *    Generate stays disabled until provider, model and key (plus a region for
 *    Amazon Bedrock) are complete. An org-saved key counts once its provider is
 *    picked — no retyping;
 *  - the window CLOSING clears a Platform selection; OPENING fills only a picker
 *    the user never touched;
 *  - Ask is NOT a picker: it answers only with the Platform model, never reads
 *    the provider list or the org's saved keys, and while the Platform model is
 *    off it offers help topics only.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const getAIProviders = jest.fn<AnyFn>();
const getAskAvailability = jest.fn<AnyFn>();
const getOrgAIConfig = jest.fn<AnyFn>();
const getOwnQuotas = jest.fn<AnyFn>();
const streamPipelineFromPrompt = jest.fn<AnyFn>();
const askAgentStream = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAIProviders: (...a: unknown[]) => getAIProviders(...a),
    getAskAvailability: (...a: unknown[]) => getAskAvailability(...a),
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    getOwnQuotas: (...a: unknown[]) => getOwnQuotas(...a),
    streamPipelineFromPrompt: (...a: unknown[]) => streamPipelineFromPrompt(...a),
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
  },
}));

import { mockAuthGuard } from './helpers/pageMocks';
import { useAIProviders } from '../src/hooks/useAIProviders';
import PromptGenerateTab from '../src/components/pipeline/PromptGenerateTab';
import { AskPanel } from '../src/components/ask/AskPanel';

const OPEN = { state: 'always-on', message: null, resumesAt: null, closesAt: null };
const CLOSED_MESSAGE = 'The platform model runs 07:45-17:00 EST and is off right now; back at 07:45';
const closed = (resumesAt: string) => ({ state: 'closed', message: CLOSED_MESSAGE, resumesAt, closesAt: null });
const DISABLED = { state: 'disabled', message: null, resumesAt: null, closesAt: null };

const platform = { id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [{ id: 'us.anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' }] };
const platformDefault = (window: unknown) => ({ provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5', window });

const available = { success: true, data: { providers: [platform], default: platformDefault(OPEN), window: OPEN } };
const disabled = { success: true, data: { providers: [], default: null, window: DISABLED } };
const scheduledOff = (resumesAt: string) => ({ success: true, data: { providers: [platform], default: null, window: closed(resumesAt) } });
const openUntil = (closesAt: string) => {
  const w = { state: 'open', message: null, resumesAt: null, closesAt };
  return { success: true, data: { providers: [platform], default: platformDefault(w), window: w } };
};

const noOrgKeys = { success: true, data: { providers: {}, aiEnabled: true } };
const orgKeys = (providers: Record<string, unknown>) => ({ success: true, data: { providers, aiEnabled: true } });
/** A long-term Bedrock key, built (never a literal secret). */
const BEDROCK_KEY = `ABSK${'Q'.repeat(28)}`;
const SHORT_TERM_KEY = `bedrock-api-key-${'z'.repeat(24)}`;

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  mockAuthGuard({ can: () => true });
  getOrgAIConfig.mockResolvedValue(noOrgKeys);
  getOwnQuotas.mockResolvedValue({ success: true, data: null });
  getAskAvailability.mockResolvedValue({ success: true, data: { available: true } });
});

describe('useAIProviders: the default', () => {
  it('preselects the Platform model while it is available', async () => {
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('platform-bedrock'));
    expect(result.current.selectedModel).toBe('us.anthropic.claude-haiku-5-5');
    expect(result.current.ready).toBe(true);
    expect(result.current.platformNotice).toBeNull();
  });

  it('preselects nothing when the platform model is disabled, and is not ready until a provider is chosen', async () => {
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.selectedProvider).toBe('');
    expect(result.current.ready).toBe(false);
    expect(result.current.missing).toBe('Choose an AI provider.');
  });

  it('preselects nothing outside the window and says when the platform model is back', async () => {
    const { result } = renderHook(() => useAIProviders(async () => scheduledOff('2099-01-01T12:45:00.000Z') as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.selectedProvider).toBe('');
    expect(result.current.platformNotice).toBe(CLOSED_MESSAGE);
  });

  it('uses an org-saved key for the picked provider without retyping', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ openai: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('openai'); });
    expect(result.current.ready).toBe(true);
    expect(result.current.credentials).toEqual({});
  });

  it('needs a typed key for a provider the organization has no key for', async () => {
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('anthropic'); });
    expect(result.current.ready).toBe(false);
    expect(result.current.missing).toBe('Enter an API key for Anthropic.');
    act(() => { result.current.setCustomApiKey('k'.repeat(24)); });
    expect(result.current.ready).toBe(true);
    expect(result.current.credentials).toEqual({ apiKey: 'k'.repeat(24) });
  });

  it('Amazon Bedrock BYOK needs a long-term key AND a region the model is offered in', async () => {
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('amazon-bedrock'); });
    expect(result.current.selectedModel).toBe('anthropic.claude-haiku-5-5');
    expect(result.current.regionOptions).toContain('eu-west-1');
    expect(result.current.regionOptions.some((r) => r.startsWith('global'))).toBe(false);

    act(() => { result.current.setCustomApiKey(SHORT_TERM_KEY); });
    expect(result.current.ready).toBe(false);
    expect(result.current.missing).toMatch(/Short-term Amazon Bedrock API keys/);

    act(() => { result.current.setCustomApiKey(BEDROCK_KEY); });
    expect(result.current.ready).toBe(false);
    expect(result.current.missing).toMatch(/region/i);

    act(() => { result.current.setProviderRegion('eu-west-1'); });
    expect(result.current.ready).toBe(true);
    expect(result.current.credentials).toEqual({ apiKey: BEDROCK_KEY, providerRegion: 'eu-west-1' });
  });

  it('an org-saved Amazon Bedrock key (with its saved region) needs nothing typed', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ 'amazon-bedrock': { configured: true, region: 'us-east-1' } }));
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('amazon-bedrock'); });
    expect(result.current.ready).toBe(true);
    expect(result.current.credentials).toEqual({});
  });
});

describe('useAIProviders: window edges while a dialog is open', () => {
  it('the window CLOSING clears a Platform selection and says why', async () => {
    const closesAt = new Date(Date.now() + 100).toISOString();
    const fetchServer = jest.fn<AnyFn>()
      .mockResolvedValueOnce(openUntil(closesAt))
      .mockResolvedValue(scheduledOff('2099-01-01T12:45:00.000Z'));
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('platform-bedrock'));
    await waitFor(() => expect(result.current.selectedProvider).toBe(''), { timeout: 3000 });
    expect(result.current.platformNotice).toBe(CLOSED_MESSAGE);
    expect(result.current.ready).toBe(false);
  });

  it('the window OPENING fills an untouched picker', async () => {
    const resumesAt = new Date(Date.now() + 100).toISOString();
    const fetchServer = jest.fn<AnyFn>()
      .mockResolvedValueOnce(scheduledOff(resumesAt))
      .mockResolvedValue(available);
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.selectedProvider).toBe('');
    await waitFor(() => expect(result.current.selectedProvider).toBe('platform-bedrock'), { timeout: 3000 });
  });

  it('the window OPENING never overrides the user\'s own pick', async () => {
    const resumesAt = new Date(Date.now() + 150).toISOString();
    const fetchServer = jest.fn<AnyFn>()
      .mockResolvedValueOnce(scheduledOff(resumesAt))
      .mockResolvedValue(available);
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('anthropic'); });
    await waitFor(() => expect(fetchServer).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await flush();
    expect(result.current.selectedProvider).toBe('anthropic');
  });
});

describe('useAIProviders: a re-read keeps the user\'s choices', () => {
  const twoModels = { ...platform, models: [...platform.models, { id: 'us.anthropic.claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }] };

  it('a re-read (window focus) keeps the Platform model the user chose', async () => {
    const w = { state: 'open', message: null, resumesAt: null, closesAt: '2099-01-01T12:00:00.000Z' };
    const res = { success: true, data: { providers: [twoModels], default: platformDefault(w), window: w } };
    const fetchServer = jest.fn<AnyFn>().mockResolvedValue(res);
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await waitFor(() => expect(result.current.selectedModel).toBe('us.anthropic.claude-haiku-5-5'));
    act(() => { result.current.setSelectedModel('us.anthropic.claude-sonnet-5-5'); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(fetchServer).toHaveBeenCalledTimes(2));
    await flush();
    expect(result.current.selectedProvider).toBe('platform-bedrock');
    expect(result.current.selectedModel).toBe('us.anthropic.claude-sonnet-5-5');
  });

  it('a key typed for an org-key provider is not sent once its field is collapsed', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ openai: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('openai'); });
    act(() => { result.current.setShowKeyOverride(true); });
    act(() => { result.current.setCustomApiKey('k'.repeat(24)); });
    expect(result.current.credentials).toEqual({ apiKey: 'k'.repeat(24) });
    // Collapsed: the picker says "Uses your organization's saved key" — so it must.
    act(() => { result.current.setShowKeyOverride(false); });
    expect(result.current.credentials).toEqual({});
    expect(result.current.ready).toBe(true);
  });

  it('picking an org-key provider after a key-required one closes the key field', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ openai: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => disabled as never));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.setSelectedProvider('anthropic'); });
    expect(result.current.showKeyOverride).toBe(true);
    act(() => { result.current.setSelectedProvider('openai'); });
    expect(result.current.showKeyOverride).toBe(false);
  });
});

describe('useAIProviders: the organization\'s saved key is preferred', () => {
  it('preselects the saved key over an available Platform model, listed first', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ openai: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('openai'));
    expect(result.current.providers.map((p) => p.id).slice(0, 2)).toEqual(['openai', 'platform-bedrock']);
    expect(result.current.currentSource).toBe('org');
    expect(result.current.showKeyOverride).toBe(false);
    expect(result.current.credentials).toEqual({});
    expect(result.current.ready).toBe(true);
  });

  it('with several saved keys, preselects the first in catalog order', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ 'amazon-bedrock': { configured: true, region: 'us-east-1' }, google: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('google'));
  });

  it('a saved Amazon Bedrock key preselects a model offered in its saved region', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ 'amazon-bedrock': { configured: true, region: 'eu-west-1' } }));
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('amazon-bedrock'));
    expect(result.current.ready).toBe(true);
  });

  it('a team uses the key it inherits from its parent organization', async () => {
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true, inherited: { providers: { anthropic: {} } } } });
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('anthropic'));
  });

  it('preselects the saved key while the Platform model is off, with no "choose a provider" notice', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => scheduledOff('2099-01-01T12:45:00.000Z') as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('anthropic'));
    expect(result.current.platformNotice).toBeNull();
    expect(result.current.ready).toBe(true);
  });

  it('the window CLOSING leaves a saved-key selection alone', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    const closesAt = new Date(Date.now() + 100).toISOString();
    const fetchServer = jest.fn<AnyFn>()
      .mockResolvedValueOnce(openUntil(closesAt))
      .mockResolvedValue(scheduledOff('2099-01-01T12:45:00.000Z'));
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('anthropic'));
    await waitFor(() => expect(fetchServer).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await flush();
    expect(result.current.selectedProvider).toBe('anthropic');
  });

  it('with no saved key, the Platform model is still the default', async () => {
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('platform-bedrock'));
  });

  it('a re-read (window focus, a window edge) keeps the Platform model the user picked over the saved key', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    const fetchServer = jest.fn<AnyFn>().mockResolvedValue(openUntil('2099-01-01T12:00:00.000Z'));
    const { result } = renderHook(() => useAIProviders(fetchServer as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('anthropic'));
    act(() => { result.current.setSelectedProvider('platform-bedrock'); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(fetchServer).toHaveBeenCalledTimes(2));
    await flush();
    expect(result.current.selectedProvider).toBe('platform-bedrock');
  });

  it('the user can still pick the Platform model', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    const { result } = renderHook(() => useAIProviders(async () => available as never));
    await waitFor(() => expect(result.current.selectedProvider).toBe('anthropic'));
    act(() => { result.current.setSelectedProvider('platform-bedrock'); });
    expect(result.current.selectedProvider).toBe('platform-bedrock');
    expect(result.current.ready).toBe(true);
  });
});

describe('From prompt picker: the saved key is the default', () => {
  it('preselects the organization\'s saved key over the Platform model', async () => {
    getAIProviders.mockResolvedValue(available);
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    render(<PromptGenerateTab />);
    const provider = await screen.findByLabelText('Provider');
    await waitFor(() => expect(provider).toHaveValue('anthropic'));
  });
});

describe('AskPanel answers only with the Platform model', () => {
  it('reads no saved key, offers no picker, and sends no provider, model or key', async () => {
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    askAgentStream.mockImplementation(async function* () { /* nothing */ });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);

    const box = await screen.findByPlaceholderText(/Ask a question/i);
    await flush();
    expect(screen.queryByLabelText('Provider')).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'how do I deploy?' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(askAgentStream).toHaveBeenCalled());
    const opts = askAgentStream.mock.calls[0]![1] as Record<string, unknown>;
    for (const field of ['provider', 'model', 'apiKey', 'providerRegion']) expect(opts).not.toHaveProperty(field);
    expect(getOrgAIConfig).not.toHaveBeenCalled();
  });
});

describe('PromptGenerateTab: Generate is disabled until the choice is complete', () => {
  it('with the platform model disabled: placeholder, no preselection, then enabled once provider + key are set', async () => {
    getAIProviders.mockResolvedValue(disabled);
    render(<PromptGenerateTab />);
    const provider = await screen.findByLabelText('Provider');
    expect(provider).toHaveValue('');
    expect(within(provider).getByRole('option', { name: 'Choose an AI provider' })).toBeInTheDocument();
    expect(within(provider).queryByRole('option', { name: /^Platform model/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('Describe your pipeline'), { target: { value: 'a node pipeline' } });
    const generate = screen.getByRole('button', { name: /Generate from prompt/ });
    expect(generate).toBeDisabled();

    fireEvent.change(provider, { target: { value: 'anthropic' } });
    expect(generate).toBeDisabled();
    fireEvent.change(screen.getByLabelText('API key for Anthropic'), { target: { value: 'k'.repeat(24) } });
    expect(generate).toBeEnabled();
  });

  it('outside the window: the Platform model is listed disabled with its reason', async () => {
    getAIProviders.mockResolvedValue(scheduledOff('2099-01-01T12:45:00.000Z'));
    render(<PromptGenerateTab />);
    const provider = await screen.findByLabelText('Provider');
    expect(within(provider).getByRole('option', { name: 'Platform model — unavailable' })).toBeDisabled();
    expect(screen.getByText(CLOSED_MESSAGE)).toBeInTheDocument();
  });

  it('available: "Platform model — default" preselected, Generate enabled, and the request names it with no key', async () => {
    getAIProviders.mockResolvedValue(available);
    streamPipelineFromPrompt.mockImplementation(async function* () { /* nothing */ });
    render(<PromptGenerateTab />);
    const provider = await screen.findByLabelText('Provider');
    expect(provider).toHaveValue('platform-bedrock');
    expect(within(provider).getByRole('option', { name: 'Platform model — default' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Describe your pipeline'), { target: { value: 'a node pipeline' } });
    const generate = screen.getByRole('button', { name: /Generate from prompt/ });
    expect(generate).toBeEnabled();
    fireEvent.click(generate);
    await waitFor(() => expect(streamPipelineFromPrompt).toHaveBeenCalled());
    expect(streamPipelineFromPrompt.mock.calls[0]!.slice(1, 3)).toEqual(['platform-bedrock', 'us.anthropic.claude-haiku-5-5']);
    expect((streamPipelineFromPrompt.mock.calls[0]![3] as Record<string, unknown>).apiKey).toBeUndefined();
  });

  it('forwards the BYOK Bedrock key with its providerRegion', async () => {
    getAIProviders.mockResolvedValue(disabled);
    streamPipelineFromPrompt.mockImplementation(async function* () { /* nothing */ });
    render(<PromptGenerateTab />);
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'amazon-bedrock' } });
    fireEvent.change(screen.getByLabelText('API key for Amazon Bedrock'), { target: { value: BEDROCK_KEY } });
    fireEvent.change(screen.getByLabelText('Region for Amazon Bedrock'), { target: { value: 'eu-west-1' } });
    fireEvent.change(screen.getByLabelText('Describe your pipeline'), { target: { value: 'a node pipeline' } });
    fireEvent.click(screen.getByRole('button', { name: /Generate from prompt/ }));
    await waitFor(() => expect(streamPipelineFromPrompt).toHaveBeenCalled());
    expect(streamPipelineFromPrompt.mock.calls[0]![3]).toMatchObject({ apiKey: BEDROCK_KEY, providerRegion: 'eu-west-1' });
  });
});

describe('AskPanel: the Platform model unavailable → help topics only, even with an org-saved key', () => {
  it.each([
    ['platform-model-disabled', { message: 'The assistant answers only with the platform model, which this deployment does not have. The help topics cover the same material.' }],
    ['scheduled-off', { message: `${CLOSED_MESSAGE}. The assistant answers only with the platform model; the help topics cover the same material until then.`, resumesAt: '2099-01-02T12:45:00.000Z' }],
  ])('%s: the reason, help topics, and no provider, key or question box', async (reason, extra) => {
    getAskAvailability.mockResolvedValue({ success: true, data: { available: false, reason, ...extra } });
    getOrgAIConfig.mockResolvedValue(orgKeys({ anthropic: { configured: true } }));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);

    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    // No Platform model is a deployment setting, like Ask turned off: no notice.
    // A closed window explains itself.
    if (reason === 'platform-model-disabled') expect(screen.queryByText(/answers only with the platform model/)).not.toBeInTheDocument();
    else expect(await screen.findByText(/answers only with the platform model/)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Ask a question/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Use an AI provider|Use your organization/i })).not.toBeInTheDocument();
    expect(getOrgAIConfig).not.toHaveBeenCalled();
  });
});
