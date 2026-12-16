// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AI providers across an organization switch, and the key field's name.
 *
 * The settings page stays mounted when the org switcher swaps the active org.
 * The card read the org's AI config once, on mount, so after a switch it kept
 * showing the PREVIOUS org's providers and AI switch — and the switch's next
 * click asked to turn AI "off" for an org where it was already off (the write
 * goes to the token's org: the new one).
 *
 * The "Update" field for a configured provider's key had only a placeholder,
 * no accessible name.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

let user = { organizationId: 'org-a' };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user })));
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed }: { onConfirmed: (t: string) => void }) => (
    <button type="button" data-testid="stepup-confirm" onClick={() => onConfirmed('tok')}>confirm</button>
  ),
}));

const getOrgAIConfig = jest.fn<AnyFn>();
const updateOrgAIConfig = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    updateOrgAIConfig: (...a: unknown[]) => updateOrgAIConfig(...a),
  },
  ApiError: class ApiError extends Error { statusCode = 0; },
}));

import { AIProviderConfig } from '../src/components/settings/AIProviderConfig';

const CONFIGS: Record<string, unknown> = {
  'org-a': { providers: { openai: { configured: true, hint: '…aaa' } }, aiEnabled: true },
  'org-b': { providers: {}, aiEnabled: false },
};

beforeEach(() => {
  jest.clearAllMocks();
  user = { organizationId: 'org-a' };
  getOrgAIConfig.mockImplementation(async () => ({ data: CONFIGS[user.organizationId] }));
});

describe('AIProviderConfig', () => {
  it('re-reads the config for the new org after an org switch', async () => {
    const { rerender } = render(<AIProviderConfig canEdit />);
    expect(await screen.findByText(/Key: …aaa/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /ai features/i })).toHaveAttribute('aria-checked', 'true');

    user = { organizationId: 'org-b' };
    rerender(<AIProviderConfig canEdit />);

    await waitFor(() => expect(getOrgAIConfig).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('switch', { name: /ai features/i })).toHaveAttribute('aria-checked', 'false'));
    expect(screen.queryByText(/Key: …aaa/)).not.toBeInTheDocument();
  });

  it('names the field a configured provider\'s new key is typed into', async () => {
    render(<AIProviderConfig canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: /^update$/i }));
    expect(screen.getByLabelText(/new api key/i)).toBeInTheDocument();
  });

  it('a write still in flight when the org switches does not paint its answer onto the new org', async () => {
    let answer!: (v: unknown) => void;
    updateOrgAIConfig.mockImplementation(() => new Promise((r) => { answer = r; }));
    const { rerender } = render(<AIProviderConfig canEdit />);
    // Turn AI off for org A; its PUT is still in flight at the switch.
    fireEvent.click(await screen.findByRole('switch', { name: /ai features/i }));
    fireEvent.click(screen.getByTestId('stepup-confirm'));
    await waitFor(() => expect(updateOrgAIConfig).toHaveBeenCalled());

    user = { organizationId: 'org-b' };
    getOrgAIConfig.mockImplementation(async () => ({ data: { providers: {}, aiEnabled: true } }));
    rerender(<AIProviderConfig canEdit />);
    await waitFor(() => expect(getOrgAIConfig).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('switch', { name: /ai features/i })).toHaveAttribute('aria-checked', 'true'));

    await act(async () => { answer({ data: { providers: { openai: { configured: true, hint: '…aaa' } }, aiEnabled: false } }); });
    expect(screen.getByRole('switch', { name: /ai features/i })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText(/Key: …aaa/)).not.toBeInTheDocument();
    expect(screen.queryByText(/turned off for this organization/)).not.toBeInTheDocument();
  });
});
