// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Sign-in card review fixes.
 *
 *   - A page restored from the back/forward cache comes back exactly as it was
 *     left: a social / SSO button left "Redirecting…" (and every other sign-in
 *     button disabled with it) by the hand-off the person just came Back from.
 *     The restore must put the card back to a usable state.
 *   - The operator recovery command shown on the card must be one that runs:
 *     `mfa-recover.js` refuses to start without naming the operator.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

const login = jest.fn<AnyFn>();
const loginWithPasskey = jest.fn<AnyFn>();
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ login, loginWithPasskey, isSubmitting: false })));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ query: {}, push: jest.fn<AnyFn>() })));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listOAuthProviders: jest.fn<AnyFn>().mockResolvedValue({ data: { providers: ['google'] } }),
    discoverSso: jest.fn<AnyFn>().mockResolvedValue({ data: { sso: false } }),
  },
}));
jest.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ passkeyAutofill: false }) }));
jest.mock('@/lib/passkeys', () => ({
  __esModule: true,
  browserSupportsWebAuthn: () => true,
  browserSupportsWebAuthnAutofill: async () => false,
  cancelPasskeyCeremony: jest.fn<AnyFn>(),
  cancelPasskeyAutofill: jest.fn<AnyFn>(),
  prefetchPasskeySignIn: async () => undefined,
  passkeyOutcomeOf: () => undefined,
  passkeyNeverStarted: () => false,
}));
// The hand-off navigates away and never settles in a test.
const startOAuthLogin = jest.fn<AnyFn>();
jest.mock('@/lib/oauth-intent', () => ({
  __esModule: true,
  startOAuthLogin: (...a: unknown[]) => startOAuthLogin(...a),
}));

import { SignInCard } from '../src/components/auth/SignInCard';
import { LostFactorHelp } from '../src/components/auth/SignInCard/LostFactorHelp';

beforeEach(() => {
  jest.clearAllMocks();
  startOAuthLogin.mockImplementation(() => new Promise(() => undefined));
});

function restoreFromBfcache() {
  const e = new Event('pageshow');
  Object.defineProperty(e, 'persisted', { value: true });
  window.dispatchEvent(e);
}

describe('sign-in card — back/forward cache restore', () => {
  it('a social sign-in left "Redirecting…" is usable again after Back', async () => {
    await act(async () => { render(<SignInCard />); });
    const google = await screen.findByRole('button', { name: /sign in with google/i });
    await act(async () => { fireEvent.click(google); });
    expect(screen.getByRole('button', { name: /redirecting/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /sign in with a passkey/i })).toBeDisabled();

    await act(async () => { restoreFromBfcache(); });

    await waitFor(() => expect(screen.getByRole('button', { name: /sign in with google/i })).toBeEnabled());
    expect(screen.getByRole('button', { name: /sign in with a passkey/i })).toBeEnabled();
  });

  it('a plain (non-bfcache) pageshow leaves an in-flight hand-off alone', async () => {
    await act(async () => { render(<SignInCard />); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /sign in with google/i })); });
    await act(async () => { window.dispatchEvent(new Event('pageshow')); });
    expect(screen.getByRole('button', { name: /redirecting/i })).toBeDisabled();
  });
});

describe('lost-factor help — the operator command', () => {
  it('names the operator, without which mfa-recover.js refuses to run', () => {
    render(<LostFactorHelp />);
    expect(screen.getByText(/scripts\/mfa-recover\.js/)).toHaveTextContent(/--email .* --operator /);
  });
});
