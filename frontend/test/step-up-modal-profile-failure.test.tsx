// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * StepUpDialog when the account's factors cannot be read.
 *
 * The fallback offers the password (the server is the real gate). On a
 * strong-factor route that fallback hides the password too, and the dialog
 * used to say "This account has neither a passkey nor an authenticator app" —
 * a claim about the account made from a failed READ, sending the person off to
 * enrol a factor they may already have. It now says the read failed and offers
 * a retry.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act } from '@testing-library/react';

const getProfile = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  ApiError: class ApiError extends Error { statusCode = 0; },
  default: {
    getProfile: (...a: unknown[]) => getProfile(...a),
    stepUpVerify: jest.fn<AnyFn>(),
    stepUpWithTotp: jest.fn<AnyFn>(),
  },
}));
jest.mock('@/lib/passkeys', () => ({ __esModule: true, stepUpWithPasskey: jest.fn<AnyFn>(), prefetchPasskeyStepUp: jest.fn<AnyFn>(async () => undefined), dropPrefetchedStepUp: jest.fn<AnyFn>(), passkeyOutcomeOf: jest.fn<AnyFn>(), cancelPasskeyCeremony: jest.fn<AnyFn>() }));
jest.mock('@/lib/step-up-reauth', () => ({ __esModule: true, runProviderReauth: jest.fn<AnyFn>() }));

import { StepUpDialog } from '../src/components/admin/StepUpDialog';

beforeEach(() => {
  jest.clearAllMocks();
  getProfile.mockRejectedValueOnce(new Error('network down'));
});

const renderDialog = async (requireStrongFactor: boolean) => {
  await act(async () => {
    render(<StepUpDialog action="Rotate the KMS key" requireStrongFactor={requireStrongFactor} onConfirmed={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
  });
};

describe('StepUpDialog — the factor read failed', () => {
  it('on a strong-factor route, says the read failed rather than that the account has no factor', async () => {
    await renderDialog(true);
    expect(screen.queryByText(/neither a passkey nor an authenticator app/i)).not.toBeInTheDocument();
    expect(screen.getByText(/couldn.t check how you can confirm/i)).toBeInTheDocument();
  });

  it('retrying the read offers the factors the account has', async () => {
    getProfile.mockResolvedValue({ data: { user: { authFactors: { hasPassword: true, passkeyCount: 0, hasTotp: true, providers: [] } } } });
    await renderDialog(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /retry/i })); });
    expect(screen.getByLabelText('Authentication code')).toBeInTheDocument();
    expect(screen.queryByText(/couldn.t check how you can confirm/i)).not.toBeInTheDocument();
  });

  it('elsewhere, still falls back to the password', async () => {
    await renderDialog(false);
    expect(screen.getByPlaceholderText('Password')).toBeInTheDocument();
    expect(screen.queryByText(/no way to confirm sensitive actions/i)).not.toBeInTheDocument();
  });
});
