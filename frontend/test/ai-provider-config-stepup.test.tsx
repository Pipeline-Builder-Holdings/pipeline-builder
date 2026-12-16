// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AIProviderConfig step-up gating. Writing a provider API key (add/update/remove)
 * persists a per-org SECRET, so the PUT is step-up-gated server-side. The component
 * must NOT call the write API on the raw click — it opens a StepUpModal first and
 * only forwards the fresh token to `updateOrgAIConfig` once the user re-confirms.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

// StepUpModal → a stub that immediately confirms with a known token, so we can
// assert the token is threaded through to the write call.
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed }: { onConfirmed: (t: string) => void }) => (
    <button data-testid="stepup-confirm" onClick={() => onConfirmed('stepup-tok')}>confirm</button>
  ),
}));

const getOrgAIConfig = jest.fn<AnyFn>();
const updateOrgAIConfig = jest.fn<AnyFn>();
// Every save tests the key against its provider first (it works here).
const testOrgAIKey = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    updateOrgAIConfig: (...a: unknown[]) => updateOrgAIConfig(...a),
    testOrgAIKey: (...a: unknown[]) => testOrgAIKey(...a),
    getAIProviders: async () => ({ data: null }),
  },
  ApiError: class ApiError extends Error { statusCode = 0; },
}));

jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' } })));

import { AIProviderConfig } from '../src/components/settings/AIProviderConfig';

beforeEach(() => {
  jest.clearAllMocks();
  getOrgAIConfig.mockResolvedValue({ data: { providers: {} } });
  testOrgAIKey.mockResolvedValue({ data: { ok: true, provider: 'openai', model: 'm' } });
  updateOrgAIConfig.mockResolvedValue({ data: { providers: { openai: { configured: true, hint: '…abc' } } } });
});

describe('AIProviderConfig — step-up on secret write', () => {
  it('opens StepUpModal on Add and forwards the token to updateOrgAIConfig', async () => {
    await act(async () => { render(<AIProviderConfig canEdit />); });

    // Choose a provider + enter a key.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByPlaceholderText(/enter api key/i), { target: { value: 'sk-secret' } });

    // Clicking Add must NOT write yet — it opens the step-up modal.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^add$/i })); });
    expect(updateOrgAIConfig).not.toHaveBeenCalled();
    expect(screen.getByTestId('stepup-confirm')).toBeInTheDocument();

    // Confirming step-up forwards the fresh token to the gated PUT.
    await act(async () => { fireEvent.click(screen.getByTestId('stepup-confirm')); });
    await waitFor(() => {
      expect(updateOrgAIConfig).toHaveBeenCalledWith({ openai: 'sk-secret' }, 'stepup-tok');
    });
  });

  it('does not write when the step-up modal is dismissed', async () => {
    await act(async () => { render(<AIProviderConfig canEdit />); });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByPlaceholderText(/enter api key/i), { target: { value: 'sk-secret' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^add$/i })); });
    // Modal shown, but never confirmed → no write.
    expect(screen.getByTestId('stepup-confirm')).toBeInTheDocument();
    expect(updateOrgAIConfig).not.toHaveBeenCalled();
  });
});

describe('AIProviderConfig — the org AI switch', () => {
  it('shows the switch ON by default and turns AI off only after step-up', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: {}, aiEnabled: true } });
    updateOrgAIConfig.mockResolvedValue({ data: { providers: {}, aiEnabled: false } });
    await act(async () => { render(<AIProviderConfig canEdit />); });

    const toggle = screen.getByRole('switch', { name: /ai features/i });
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(toggle);
    expect(updateOrgAIConfig).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByTestId('stepup-confirm')); });

    await waitFor(() => expect(updateOrgAIConfig).toHaveBeenCalledWith({ aiEnabled: false }, 'stepup-tok'));
    expect(screen.getByRole('switch', { name: /ai features/i })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/ai features turned off/i)).toBeInTheDocument();
  });

  it('reflects an org that turned AI off, read-only without org_settings:write', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: {}, aiEnabled: false } });
    await act(async () => { render(<AIProviderConfig canEdit={false} />); });

    const toggle = screen.getByRole('switch', { name: /ai features/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeDisabled();
  });
});

describe('AIProviderConfig — Amazon Bedrock BYOK (key + region)', () => {
  /** A long-term Bedrock key, built (never a literal secret). */
  const BEDROCK_KEY = `ABSK${'Q'.repeat(28)}`;

  it('adds a Bedrock key only with a long-term key AND a region, and saves both', async () => {
    updateOrgAIConfig.mockResolvedValue({ data: { providers: { 'amazon-bedrock': { configured: true, hint: '…QQQ', region: 'eu-west-1' } } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'amazon-bedrock' } });
    const add = screen.getByRole('button', { name: /^add$/i });

    // A short-term key is refused before any step-up, saying why.
    fireEvent.change(screen.getByPlaceholderText(/ABSK/), { target: { value: `bedrock-api-key-${'z'.repeat(24)}` } });
    expect(screen.getByText(/Short-term Amazon Bedrock API keys/)).toBeInTheDocument();
    expect(add).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText(/ABSK/), { target: { value: BEDROCK_KEY } });
    expect(add).toBeDisabled(); // no region yet
    const region = screen.getByLabelText('Region');
    expect(Array.from((region as HTMLSelectElement).options).map((o) => o.value)).toContain('eu-west-1');
    fireEvent.change(region, { target: { value: 'eu-west-1' } });
    expect(add).toBeEnabled();

    await act(async () => { fireEvent.click(add); });
    await act(async () => { fireEvent.click(screen.getByTestId('stepup-confirm')); });
    await waitFor(() => expect(updateOrgAIConfig).toHaveBeenCalledWith(
      { 'amazon-bedrock': BEDROCK_KEY, regions: { 'amazon-bedrock': 'eu-west-1' } }, 'stepup-tok',
    ));
    expect(await screen.findByText(/Region: eu-west-1/)).toBeInTheDocument();
  });

  it('updating a saved Bedrock key keeps its region preselected and sends it', async () => {
    getOrgAIConfig.mockResolvedValue({ data: { providers: { 'amazon-bedrock': { configured: true, hint: '…QQQ', region: 'us-east-1' } } } });
    await act(async () => { render(<AIProviderConfig canEdit />); });
    expect(screen.getByText(/Region: us-east-1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(screen.getByLabelText('Region for Amazon Bedrock')).toHaveValue('us-east-1');
    fireEvent.change(screen.getByLabelText('New API key for Amazon Bedrock'), { target: { value: BEDROCK_KEY } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await act(async () => { fireEvent.click(screen.getByTestId('stepup-confirm')); });
    await waitFor(() => expect(updateOrgAIConfig).toHaveBeenCalledWith(
      { 'amazon-bedrock': BEDROCK_KEY, regions: { 'amazon-bedrock': 'us-east-1' } }, 'stepup-tok',
    ));
  });
});
