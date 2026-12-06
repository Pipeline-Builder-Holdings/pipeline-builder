// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Only one WebAuthn request may be outstanding per page. The sign-in page arms
 * an autofill (conditional UI) request on mount, and the explicit passkey
 * button starts a modal one. These pin the hand-off between them:
 *
 *  - the button's request waits until the autofill request has really ENDED
 *    (aborted and settled) before asking the browser — Safari leaves a modal
 *    request started on top of a still-unwinding conditional one waiting with
 *    no sheet, which looked like an endless spinner;
 *  - an autofill request whose options arrive after the button was pressed
 *    stands down instead of starting, so it cannot abort the button's request.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';

const startAuthentication = jest.fn<AnyFn>();
const cancelCeremony = jest.fn<AnyFn>();
jest.mock('@simplewebauthn/browser', () => ({
  startAuthentication: (...a: unknown[]) => startAuthentication(...a),
  startRegistration: jest.fn(),
  browserSupportsWebAuthn: () => true,
  browserSupportsWebAuthnAutofill: async () => true,
  WebAuthnAbortService: { cancelCeremony: () => cancelCeremony() },
}));

const getPasskeyLoginOptions = jest.fn<AnyFn>();
const completePasskeyLogin = jest.fn<AnyFn>();
jest.mock('../src/lib/api', () => ({
  __esModule: true,
  default: {
    getPasskeyLoginOptions: (...a: unknown[]) => getPasskeyLoginOptions(...a),
    completePasskeyLogin: (...a: unknown[]) => completePasskeyLogin(...a),
  },
}));

import { cancelPasskeyCeremony, signInWithPasskey } from '../src/lib/passkeys';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const options = (id: string) => ({ success: true, data: { ceremonyId: id, options: { challenge: id } } });
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  jest.clearAllMocks();
  completePasskeyLogin.mockResolvedValue({ success: true });
});

describe('passkey sign-in ceremonies', () => {
  it('starts the button request only after the autofill request has ended', async () => {
    const autofillCeremony = deferred<unknown>();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto')).mockResolvedValueOnce(options('button'));
    startAuthentication.mockImplementationOnce(() => autofillCeremony.promise);
    startAuthentication.mockImplementationOnce(async () => ({ id: 'cred' }));
    // The abort only takes effect asynchronously, as in a real browser.
    cancelCeremony.mockImplementation(() => { setTimeout(() => autofillCeremony.reject(abortError()), 20); });

    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await flush();
    expect(startAuthentication).toHaveBeenCalledTimes(1);

    const button = signInWithPasskey();
    await flush();
    // Options are in, but the autofill request is still unwinding: no second request yet.
    expect(startAuthentication).toHaveBeenCalledTimes(1);

    await button;
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    expect(startAuthentication.mock.calls[1]?.[0]).toMatchObject({ useBrowserAutofill: false, optionsJSON: { challenge: 'button' } });
    expect((await autofill as Error).name).toBe('AbortError');
    expect(completePasskeyLogin).toHaveBeenCalledWith({ ceremonyId: 'button', response: { id: 'cred' } });
  });

  it('an autofill request whose options arrive after the button was pressed never starts', async () => {
    const autofillOptions = deferred<unknown>();
    getPasskeyLoginOptions.mockImplementationOnce(() => autofillOptions.promise).mockResolvedValueOnce(options('button'));
    startAuthentication.mockImplementation(async () => ({ id: 'cred' }));

    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await flush();
    await signInWithPasskey();
    autofillOptions.resolve(options('auto'));

    expect((await autofill as Error).name).toBe('AbortError');
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ useBrowserAutofill: false });
  });

  it('cancelPasskeyCeremony resolves once the pending request has ended', async () => {
    const autofillCeremony = deferred<unknown>();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto'));
    startAuthentication.mockImplementationOnce(() => autofillCeremony.promise);
    cancelCeremony.mockImplementation(() => { setTimeout(() => autofillCeremony.reject(abortError()), 20); });

    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await flush();
    let ended = false;
    const cancelled = Promise.resolve(cancelPasskeyCeremony()).then(() => { ended = true; });
    await flush();
    expect(ended).toBe(false);
    await cancelled;
    expect(ended).toBe(true);
    await autofill;
  });
});
