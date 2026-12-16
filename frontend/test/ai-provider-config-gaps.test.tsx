// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AIProviderConfig:
 *  - no false "No AI providers configured yet" while loading or after a failed read;
 *  - an Amazon Bedrock region change without re-entering the key;
 *  - the Platform model's state, so an admin can tell whether members have a default;
 *  - testing a key against its provider (a saved one, and before a save);
 *  - the add row wraps on a phone; a read-only viewer sees the key hint once.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { platformAvailable, platformDisabled, platformScheduledOff, CLOSED_MESSAGE } from './helpers/aiProviderFixtures';

jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ action, onConfirmed }: { action: string; onConfirmed: (t: string) => void }) => (
    <button data-testid="stepup-confirm" data-action={action} onClick={() => onConfirmed('stepup-tok')}>confirm</button>
  ),
}));

class MockApiError extends Error {
  constructor(message: string, public statusCode: number, public code?: string) { super(message); }
}

const getOrgAIConfig = jest.fn<AnyFn>();
const updateOrgAIConfig = jest.fn<AnyFn>();
const testOrgAIKey = jest.fn<AnyFn>();
const getAIProviders = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    updateOrgAIConfig: (...a: unknown[]) => updateOrgAIConfig(...a),
    testOrgAIKey: (...a: unknown[]) => testOrgAIKey(...a),
    getAIProviders: (...a: unknown[]) => getAIProviders(...a),
  },
  ApiError: MockApiError,
}));

jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' } })));

import { AIProviderConfig } from '../src/components/settings/AIProviderConfig';

/** A long-term Bedrock key, built (never a literal secret). */
const BEDROCK_KEY = `ABSK${'Q'.repeat(28)}`;
const OPENAI_KEY = `sk-${'x'.repeat(24)}`;

beforeEach(() => {
  jest.clearAllMocks();
  getOrgAIConfig.mockResolvedValue({ data: { providers: {} } });
  updateOrgAIConfig.mockResolvedValue({ data: { providers: {} } });
  testOrgAIKey.mockResolvedValue({ data: { ok: true, provider: 'openai', model: 'gpt-test' } });
  getAIProviders.mockResolvedValue(platformAvailable());
});

describe('AIProviderConfig — loading and load failure', () => {
  it('shows a loading state, not the empty state and Add form, while the config is read', async () => {
    getOrgAIConfig.mockReturnValue(new Promise(() => {}));
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(screen.getByText(/Loading/)).toBeInTheDocument();
    expect(screen.queryByText(/No AI providers configured yet/)).not.toBeInTheDocument();
    expect(screen.queryByText('Add provider')).not.toBeInTheDocument();
  });

  it('after a failed read shows only the Retry, not a false empty state', async () => {
    getOrgAIConfig.mockRejectedValue(new MockApiError('boom', 500));
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText(/No AI providers configured yet/)).not.toBeInTheDocument();
    expect(screen.queryByText('Add provider')).not.toBeInTheDocument();
  });
});

describe('AIProviderConfig — Amazon Bedrock region change', () => {
  it('saves a new region alone, keeping the stored key', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: { 'amazon-bedrock': { configured: true, hint: '…QQQ', region: 'us-east-1' } } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
    expect(screen.getByLabelText('New API key for Amazon Bedrock')).toHaveAttribute('placeholder', 'Leave empty to keep the current key');
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.change(screen.getByLabelText('Region for Amazon Bedrock'), { target: { value: 'eu-west-1' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    const confirm = await screen.findByTestId('stepup-confirm');
    expect(confirm.dataset.action).toMatch(/change the Amazon Bedrock region/);
    // The saved key is tested in its new region first.
    expect(testOrgAIKey).toHaveBeenCalledWith({ provider: 'amazon-bedrock', region: 'eu-west-1' });
    await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(updateOrgAIConfig).toHaveBeenCalledWith({ regions: { 'amazon-bedrock': 'eu-west-1' } }, 'stepup-tok'));
  });
});

describe('AIProviderConfig — the Platform model', () => {
  it('says the Platform model is the members\' default', async () => {
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(await screen.findByText(/Available — default for members \(Amazon Bedrock · Claude Haiku 5\.5\)/)).toBeInTheDocument();
  });

  it('outside its window, says why there is no default', async () => {
    getAIProviders.mockResolvedValue(platformScheduledOff());
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(await screen.findByText(CLOSED_MESSAGE, { exact: false })).toBeInTheDocument();
  });

  it('with no Platform model and no saved key, says members must choose a provider', async () => {
    getAIProviders.mockResolvedValue(platformDisabled());
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(await screen.findByText(/Members must choose a provider: no organization key is saved/)).toBeInTheDocument();
  });
});

describe('AIProviderConfig — testing a key', () => {
  it('tests a saved key and says it works', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: { openai: { configured: true, hint: '…abc' } } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Test key' })); });
    expect(testOrgAIKey).toHaveBeenCalledWith({ provider: 'openai' });
    expect(await screen.findByText('Key works · gpt-test')).toBeInTheDocument();
  });

  it('says a saved key was rejected (422 AI_KEY_INVALID)', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: { openai: { configured: true, hint: '…abc' } } } });
    testOrgAIKey.mockRejectedValue(new MockApiError('Incorrect API key provided', 422, 'AI_KEY_INVALID'));
    await act(async () => { render(<AIProviderConfig canEdit />); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Test key' })); });
    expect(await screen.findByText(/OpenAI rejected this key: Incorrect API key provided/)).toBeInTheDocument();
  });

  it('a new key the provider rejects is not saved: no step-up opens', async () => {
    testOrgAIKey.mockRejectedValue(new MockApiError('bad key', 422, 'AI_KEY_INVALID'));
    await act(async () => { render(<AIProviderConfig canEdit />); });
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByPlaceholderText(/enter api key/i), { target: { value: OPENAI_KEY } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^add$/i })); });
    expect(testOrgAIKey).toHaveBeenCalledWith({ provider: 'openai', apiKey: OPENAI_KEY });
    expect(await screen.findByText(/OpenAI rejected this key: bad key/)).toBeInTheDocument();
    expect(screen.queryByTestId('stepup-confirm')).not.toBeInTheDocument();
  });

  it('an unreachable provider does not block a save, and says so', async () => {
    testOrgAIKey.mockRejectedValue(new MockApiError('timeout', 502, 'AI_PROVIDER_UNAVAILABLE'));
    await act(async () => { render(<AIProviderConfig canEdit />); });
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'amazon-bedrock' } });
    fireEvent.change(screen.getByPlaceholderText(/ABSK/), { target: { value: BEDROCK_KEY } });
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'eu-west-1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^add$/i })); });
    expect(testOrgAIKey).toHaveBeenCalledWith({ provider: 'amazon-bedrock', apiKey: BEDROCK_KEY, region: 'eu-west-1' });
    expect(await screen.findByText(/Could not reach Amazon Bedrock to check the key/)).toBeInTheDocument();
    expect(screen.getByTestId('stepup-confirm')).toBeInTheDocument();
  });
});

describe('AIProviderConfig — the key saved is the key tested', () => {
  it('a key edited while its test runs is not what gets saved: the tested key is', async () => {
    let finish!: (v: unknown) => void;
    testOrgAIKey.mockImplementation(() => new Promise((r) => { finish = r; }));
    await act(async () => { render(<AIProviderConfig canEdit />); });
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'openai' } });
    const box = screen.getByPlaceholderText(/enter api key/i);
    fireEvent.change(box, { target: { value: OPENAI_KEY } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^add$/i })); });
    // Edited while the provider is still checking the first key.
    fireEvent.change(box, { target: { value: `sk-${'y'.repeat(24)}` } });
    await act(async () => { finish({ data: { ok: true, provider: 'openai', model: 'gpt-test' } }); });
    await act(async () => { fireEvent.click(await screen.findByTestId('stepup-confirm')); });
    await waitFor(() => expect(updateOrgAIConfig).toHaveBeenCalledWith({ openai: OPENAI_KEY }, 'stepup-tok'));
  });
});

describe('AIProviderConfig — layout and read-only', () => {
  it('the add row stacks on a phone', async () => {
    await act(async () => { render(<AIProviderConfig canEdit />); });
    const row = (await screen.findByLabelText('Provider')).closest('div.flex');
    expect(row?.className).toMatch(/flex-col sm:flex-row/);
  });

  it('a read-only viewer sees the stored-key hint as-is, not as the end of the key', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: { openai: { configured: true, hint: '***encrypted' } } } });
    await act(async () => { render(<AIProviderConfig canEdit={false} />); });
    expect(await screen.findByText('Key: ***encrypted')).toBeInTheDocument();
    expect(screen.queryByText(/Key ending in/)).not.toBeInTheDocument();
  });

  it('a read-only viewer sees the key hint once, and no Test key', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: { openai: { configured: true, hint: '…abc' } } } });
    await act(async () => { render(<AIProviderConfig canEdit={false} />); });
    expect(await screen.findAllByText(/…abc/)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Test key' })).not.toBeInTheDocument();
  });
});

describe('AIProviderConfig — inherited keys, the parent switch, and key health', () => {
  it('lists a key inherited from the parent organization', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: {}, aiEnabled: true, inherited: { providers: { anthropic: { fromOrgId: 'parent-1' } } } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    const row = (await screen.findByText(/uses the key from the parent organization/)).closest('[data-testid="inherited-provider"]');
    expect(row).toHaveTextContent('Anthropic');
    expect(row).toHaveTextContent('Inherited');
    expect(screen.queryByText(/No AI providers configured yet/)).not.toBeInTheDocument();
  });

  it('says a parent organization turned AI off, and locks the switch', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: {}, aiEnabled: false, inherited: { aiDisabledBy: 'parent-1', providers: {} } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(await screen.findByText(/Turned off by a parent organization/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /ai features/i })).toBeDisabled();
  });

  it('warns about a key that no longer decrypts, and shows when a key was saved and last used', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { aiEnabled: true, providers: {
      openai: { configured: true, hint: '…abc', readable: false },
      anthropic: { configured: true, hint: '…xyz', setAt: '2026-11-01T10:00:00.000Z', lastReadAt: '2026-12-01T10:00:00.000Z' },
    } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(await screen.findByText(/Key can't be decrypted — re-save it/)).toBeInTheDocument();
    expect(screen.getByText(/^Saved .+ · last used .+$/)).toBeInTheDocument();
  });
});
