// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * StepUpModal offers exactly the factors the account actually has, read from
 * `GET /user/profile`'s `authFactors` — and offers a passkey FIRST when there is
 * one, because it is the strongest option here and takes a touch rather than a
 * typed secret.
 *
 * The other half of the contract is what happens when a ceremony ends without a
 * credential: the browser reports a dismissed prompt as `NotAllowedError`, which
 * is a CANCEL. It must leave the modal open and silent, never show a red banner.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

const getProfile = jest.fn<AnyFn>();
const stepUpVerify = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  ApiError: class ApiError extends Error { statusCode = 0; },
  default: {
    getProfile: (...a: unknown[]) => getProfile(...a),
    stepUpVerify: (...a: unknown[]) => stepUpVerify(...a),
  },
}));

const stepUpWithPasskey = jest.fn<AnyFn>();
const cancelPasskeyCeremony = jest.fn<AnyFn>(async () => undefined);
const prefetchPasskeyStepUp = jest.fn<AnyFn>(async () => undefined);
const dropPrefetchedStepUp = jest.fn<AnyFn>();
jest.mock('@/lib/passkeys', () => ({
  __esModule: true,
  stepUpWithPasskey: (...a: unknown[]) => stepUpWithPasskey(...a),
  cancelPasskeyCeremony: (...a: unknown[]) => cancelPasskeyCeremony(...a),
  prefetchPasskeyStepUp: (...a: unknown[]) => prefetchPasskeyStepUp(...a),
  dropPrefetchedStepUp: (...a: unknown[]) => dropPrefetchedStepUp(...a),
  passkeyOutcomeOf: (err: unknown) => (err as { outcome?: string } | null)?.outcome,
}));

const runProviderReauth = jest.fn<AnyFn>();
jest.mock('@/lib/step-up-reauth', () => ({
  __esModule: true,
  runProviderReauth: (...a: unknown[]) => runProviderReauth(...a),
}));

import Router from 'next/router';
import { StepUpDialog } from '../src/components/admin/StepUpDialog';

const factors = (over: Record<string, unknown> = {}) => ({
  hasPassword: false, passkeyCount: 0, hasTotp: false, providers: [], ...over,
});

const renderModal = async (authFactors: Record<string, unknown>, onConfirmed = jest.fn<AnyFn>()) => {
  getProfile.mockResolvedValue({ data: { user: { authFactors } } });
  await act(async () => {
    render(<StepUpDialog action="Delete the org" onConfirmed={onConfirmed} onClose={jest.fn<AnyFn>()} />);
  });
  return onConfirmed;
};

beforeEach(() => {
  jest.clearAllMocks();
  stepUpVerify.mockResolvedValue({ success: true, data: { stepUpToken: 'pw-token' } });
  stepUpWithPasskey.mockResolvedValue('passkey-token');
});

describe('StepUpModal — which factors it offers', () => {
  it('offers only the password when that is all the account has', async () => {
    await renderModal(factors({ hasPassword: true }));
    expect(screen.getByPlaceholderText('Password')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /use a passkey/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in again with/i })).not.toBeInTheDocument();
  });

  it('offers a passkey when the account has one, alongside the password', async () => {
    await renderModal(factors({ hasPassword: true, passkeyCount: 2 }));
    expect(screen.getByRole('button', { name: /use a passkey/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Password')).toBeInTheDocument();
  });

  it('offers only the passkey for a passwordless account that has one', async () => {
    await renderModal(factors({ passkeyCount: 1 }));
    expect(screen.getByRole('button', { name: /use a passkey/i })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Password')).not.toBeInTheDocument();
  });

  it('offers provider re-auth for an account with neither a password nor a passkey', async () => {
    await renderModal(factors({ providers: [{ type: 'oauth', provider: 'google' }] }));
    expect(screen.getByRole('button', { name: /sign in again with google/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /use a passkey/i })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Password')).not.toBeInTheDocument();
  });

  it('points an account with NO factor at the passkey settings instead of a dead end', async () => {
    await renderModal(factors());
    expect(screen.getByText(/no way to confirm sensitive actions/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /security/i }))
      .toHaveAttribute('href', '/dashboard/security?tab=factors#passkeys');
  });
});

// The tap must ask the browser inside its own click (Safari may refuse, or show
// nothing, after a network round trip): the challenge is fetched when the
// dialog offers a passkey, and let go of when it closes.
describe('StepUpModal — the passkey challenge is fetched before the tap', () => {
  it('fetches it once the dialog offers a passkey', async () => {
    await renderModal(factors({ hasPassword: true, passkeyCount: 1 }));
    expect(prefetchPasskeyStepUp).toHaveBeenCalledTimes(1);
  });

  it('fetches nothing when no passkey is offered', async () => {
    await renderModal(factors({ hasPassword: true }));
    expect(prefetchPasskeyStepUp).not.toHaveBeenCalled();
  });

  it('lets go of it when the dialog closes', async () => {
    getProfile.mockResolvedValue({ data: { user: { authFactors: factors({ passkeyCount: 1 }) } } });
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<StepUpDialog action="Delete the org" onConfirmed={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />); });
    expect(dropPrefetchedStepUp).not.toHaveBeenCalled();
    view.unmount();
    expect(dropPrefetchedStepUp).toHaveBeenCalled();
  });

  // The first tap spent the prefetched challenge. Without another, a second tap
  // after a dismissed (or timed-out) sheet would fetch first — the very wait
  // Safari holds against the tap.
  it('fetches the next one when a sheet was dismissed or timed out, ready for another tap', async () => {
    stepUpWithPasskey.mockRejectedValueOnce(Object.assign(new Error('The operation was not allowed'), { name: 'NotAllowedError', outcome: 'not_allowed' }));
    await renderModal(factors({ passkeyCount: 1 }));
    expect(prefetchPasskeyStepUp).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    expect(prefetchPasskeyStepUp).toHaveBeenCalledTimes(2);
  });

  it('fetches none after a failure the server answered (a refusal, a rate limit): retrying it would only spend the budget', async () => {
    stepUpWithPasskey.mockRejectedValueOnce(Object.assign(new Error('Too many step-up attempts'), { statusCode: 429, outcome: 'error' }));
    await renderModal(factors({ passkeyCount: 1 }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    expect(prefetchPasskeyStepUp).toHaveBeenCalledTimes(1);
  });
});

describe('StepUpModal — the passkey path', () => {
  it('hands the step-up token from the passkey ceremony to onConfirmed', async () => {
    const onConfirmed = await renderModal(factors({ passkeyCount: 1 }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith('passkey-token'));
  });

  it('stays silent when the person dismisses the browser prompt', async () => {
    stepUpWithPasskey.mockRejectedValue(Object.assign(new Error('The operation was not allowed'), { name: 'NotAllowedError' }));
    const onConfirmed = await renderModal(factors({ passkeyCount: 1 }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    await waitFor(() => expect(stepUpWithPasskey).toHaveBeenCalled());
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The modal is still usable — a cancel is not a failed attempt.
    expect(screen.getByRole('button', { name: /use a passkey/i })).toBeEnabled();
  });

  it('puts focus back on the passkey button when the attempt ends with the dialog still open', async () => {
    let reject!: (e: unknown) => void;
    stepUpWithPasskey.mockImplementation(() => new Promise((_, rej) => { reject = rej; }));
    await renderModal(factors({ passkeyCount: 1 }));
    const button = screen.getByRole('button', { name: /use a passkey/i });
    button.focus();
    await act(async () => { fireEvent.click(button); });
    // A focused control that becomes disabled loses focus to the body (Chrome).
    expect(button).toBeDisabled();
    button.blur();
    await act(async () => { reject(Object.assign(new Error('The operation was not allowed'), { name: 'NotAllowedError' })); });
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveFocus();
  });

  it('shows a real failure', async () => {
    stepUpWithPasskey.mockRejectedValue(new Error('Server said no'));
    await renderModal(factors({ passkeyCount: 1 }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    expect(await screen.findByText('Server said no')).toBeInTheDocument();
  });

  it('still confirms with the password when both are available', async () => {
    const onConfirmed = await renderModal(factors({ hasPassword: true, passkeyCount: 1 }));
    fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'hunter2' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^confirm$/i })); });
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith('pw-token'));
    expect(stepUpWithPasskey).not.toHaveBeenCalled();
  });
});

/**
 * The org's approved-authenticator list may accept none of the account's
 * passkeys: the server refuses the passkey step-up with 403
 * WEBAUTHN_AUTHENTICATOR_NOT_ALLOWED. The dialog says so once, stops offering
 * the passkey, and moves on to the next factor — or says there is none.
 */
describe('StepUpModal — passkeys the organization does not allow', () => {
  const refusal = () => Object.assign(
    new Error('Your organization does not allow this kind of passkey.'),
    { code: 'WEBAUTHN_AUTHENTICATOR_NOT_ALLOWED', statusCode: 403 },
  );

  it('drops the passkey and moves focus to the authenticator app', async () => {
    stepUpWithPasskey.mockRejectedValue(refusal());
    await renderModal(factors({ passkeyCount: 1, hasTotp: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    expect(await screen.findByText('Your organization does not allow this kind of passkey.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /use a passkey/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Authentication code')).toHaveFocus();
    expect(screen.getAllByText('Your organization does not allow this kind of passkey.')).toHaveLength(1);
  });

  it('falls back to the password where the route accepts it', async () => {
    stepUpWithPasskey.mockRejectedValue(refusal());
    await renderModal(factors({ passkeyCount: 2, hasPassword: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    await waitFor(() => expect(screen.queryByRole('button', { name: /use a passkey/i })).not.toBeInTheDocument());
    expect(screen.getByPlaceholderText('Password')).toHaveFocus();
  });

  it('says clearly when nothing else can confirm, instead of offering the passkey again', async () => {
    stepUpWithPasskey.mockRejectedValue(refusal());
    await renderModal(factors({ passkeyCount: 1 }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    await waitFor(() => expect(screen.queryByRole('button', { name: /use a passkey/i })).not.toBeInTheDocument());
    expect(screen.getByText(/none of your passkeys is accepted/i)).toBeInTheDocument();
    expect(stepUpWithPasskey).toHaveBeenCalledTimes(1);
  });
});

/**
 * A passkey prompt outliving the dialog that asked for it would leave the page
 * with a WebAuthn request nobody is waiting for — and block the next one. So
 * closing the dialog, unmounting it, or navigating away aborts a pending
 * passkey confirmation; with none pending, nothing is touched.
 */
describe('StepUpModal — a pending passkey prompt does not outlive the dialog', () => {
  const startPasskey = async (onClose = jest.fn<AnyFn>()) => {
    getProfile.mockResolvedValue({ data: { user: { authFactors: factors({ passkeyCount: 1 }) } } });
    stepUpWithPasskey.mockImplementation(() => new Promise(() => undefined));
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<StepUpDialog action="Delete the org" onConfirmed={jest.fn<AnyFn>()} onClose={onClose} />);
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /use a passkey/i })); });
    return view;
  };

  it('closing the dialog aborts it, as the person\'s own cancel', async () => {
    const onClose = jest.fn<AnyFn>();
    await startPasskey(onClose);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^cancel$/i })); });
    expect(cancelPasskeyCeremony).toHaveBeenCalledWith({ byUser: true });
    expect(onClose).toHaveBeenCalled();
  });

  it('unmounting aborts it', async () => {
    const view = await startPasskey();
    view.unmount();
    expect(cancelPasskeyCeremony).toHaveBeenCalled();
  });

  it('navigating away aborts it', async () => {
    await startPasskey();
    act(() => { Router.events.emit('routeChangeStart', '/elsewhere', { shallow: false }); });
    expect(cancelPasskeyCeremony).toHaveBeenCalled();
  });

  it('touches nothing when no passkey prompt is pending', async () => {
    getProfile.mockResolvedValue({ data: { user: { authFactors: factors({ hasPassword: true, passkeyCount: 1 }) } } });
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<StepUpDialog action="Delete the org" onConfirmed={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    });
    act(() => { Router.events.emit('routeChangeStart', '/elsewhere', { shallow: false }); });
    view.unmount();
    expect(cancelPasskeyCeremony).not.toHaveBeenCalled();
  });
});
