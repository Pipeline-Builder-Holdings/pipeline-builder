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
 *
 * And what the button does about the waits around it: its challenge is fetched
 * BEFORE the tap (single-use, refetched when used or near expiry) so a tap is
 * not a network round trip from the sheet; a watchdog of our own ends a request
 * the browser never answers; a Cancel ends it at once; and every outcome is
 * classified (a NotAllowedError inside a second could not have come from a
 * person) and reported. Step-up and enrolment go through the same
 * one-request-at-a-time hand-off.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';

const startAuthentication = jest.fn<AnyFn>();
const startRegistration = jest.fn<AnyFn>();
const cancelCeremony = jest.fn<AnyFn>();
jest.mock('@simplewebauthn/browser', () => ({
  startAuthentication: (...a: unknown[]) => startAuthentication(...a),
  startRegistration: (...a: unknown[]) => startRegistration(...a),
  browserSupportsWebAuthn: () => true,
  browserSupportsWebAuthnAutofill: async () => true,
  WebAuthnAbortService: { cancelCeremony: () => cancelCeremony() },
}));

const getPasskeyLoginOptions = jest.fn<AnyFn>();
const completePasskeyLogin = jest.fn<AnyFn>();
const getPasskeyStepUpOptions = jest.fn<AnyFn>();
const verifyPasskeyStepUp = jest.fn<AnyFn>();
const verifyPasskeyRegistration = jest.fn<AnyFn>();
const getPasskeyRegistrationOptions = jest.fn<AnyFn>();
jest.mock('../src/lib/api', () => ({
  __esModule: true,
  default: {
    getPasskeyLoginOptions: (...a: unknown[]) => getPasskeyLoginOptions(...a),
    completePasskeyLogin: (...a: unknown[]) => completePasskeyLogin(...a),
    getPasskeyStepUpOptions: (...a: unknown[]) => getPasskeyStepUpOptions(...a),
    verifyPasskeyStepUp: (...a: unknown[]) => verifyPasskeyStepUp(...a),
    verifyPasskeyRegistration: (...a: unknown[]) => verifyPasskeyRegistration(...a),
    getPasskeyRegistrationOptions: (...a: unknown[]) => getPasskeyRegistrationOptions(...a),
  },
}));

const reportPasskeyOutcome = jest.fn<AnyFn>();
jest.mock('../src/lib/telemetry/passkey', () => ({
  reportPasskeyOutcome: (...a: unknown[]) => reportPasskeyOutcome(...a),
}));

import {
  beginPasskeyRegistration,
  cancelPasskeyAutofill,
  cancelPasskeyCeremony,
  finishPasskeyRegistration,
  isPasskeyChallengeExpired,
  isPasskeyPromptStuck,
  isPasskeyRetryTap,
  passkeyNeverStarted,
  passkeyOutcomeOf,
  dropPrefetchedStepUp,
  prefetchPasskeySignIn,
  prefetchPasskeyStepUp,
  signInWithPasskey,
  stepUpWithPasskey,
  CHALLENGE_SAFETY_MARGIN_MS,
  FAST_FAILURE_MS,
  WATCHDOG_GRACE_MS,
  __resetPasskeysForTests,
} from '../src/lib/passkeys';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const notAllowed = () => Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });
const options = (id: string, timeout = 120_000) => ({ success: true, data: { ceremonyId: id, options: { challenge: id, timeout } } });
const flush = () => new Promise((r) => setTimeout(r, 0));
const reported = () => reportPasskeyOutcome.mock.calls.map(([mode, outcome]) => `${mode}:${outcome}`);

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  jest.useRealTimers();
  __resetPasskeysForTests();
  getPasskeyLoginOptions.mockReset();
  getPasskeyStepUpOptions.mockReset();
  startAuthentication.mockReset();
  startRegistration.mockReset();
  cancelCeremony.mockReset();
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

  it('reports started and succeeded for a button sign-in, and an aborted autofill request as superseded', async () => {
    const autofillCeremony = deferred<unknown>();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto')).mockResolvedValueOnce(options('button'));
    startAuthentication.mockImplementationOnce(() => autofillCeremony.promise);
    startAuthentication.mockImplementationOnce(async () => ({ id: 'cred' }));
    cancelCeremony.mockImplementation(() => { setTimeout(() => autofillCeremony.reject(abortError()), 5); });

    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await flush();
    await signInWithPasskey();
    expect(passkeyOutcomeOf(await autofill)).toBe('aborted_superseded');
    expect(reported()).toEqual(['autofill:started', 'autofill:aborted_superseded', 'button:started', 'button:succeeded']);
  });
});

describe('the pre-fetched button challenge', () => {
  it('a tap uses the challenge fetched beforehand: no request between the tap and the browser', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre'));
    startAuthentication.mockImplementation(async () => ({ id: 'cred' }));
    await prefetchPasskeySignIn();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);

    await signInWithPasskey();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'pre' }, useBrowserAutofill: false });
    expect(completePasskeyLogin).toHaveBeenCalledWith({ ceremonyId: 'pre', response: { id: 'cred' } });
  });

  it('with autofill waiting, the tap only awaits its teardown — still no network', async () => {
    const autofillCeremony = deferred<unknown>();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto')).mockResolvedValueOnce(options('pre'));
    startAuthentication.mockImplementationOnce(() => autofillCeremony.promise);
    startAuthentication.mockImplementationOnce(async () => ({ id: 'cred' }));
    cancelCeremony.mockImplementation(() => { setTimeout(() => autofillCeremony.reject(abortError()), 20); });

    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await prefetchPasskeySignIn();
    await flush();
    const button = signInWithPasskey();
    await flush();
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await button;
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
    expect(startAuthentication.mock.calls[1]?.[0]).toMatchObject({ optionsJSON: { challenge: 'pre' } });
    await autofill;
  });

  it('is single-use: the next tap fetches a new challenge rather than replay the spent one', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre')).mockResolvedValueOnce(options('fresh'));
    startAuthentication.mockRejectedValueOnce(notAllowed()).mockResolvedValueOnce({ id: 'cred' });
    await prefetchPasskeySignIn();
    await expect(signInWithPasskey()).rejects.toMatchObject({ name: 'NotAllowedError' });
    await signInWithPasskey();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
    expect(startAuthentication.mock.calls[1]?.[0]).toMatchObject({ optionsJSON: { challenge: 'fresh' } });
  });

  it('prefetching again while an unused fresh challenge is held costs no request; after use it fetches', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre')).mockResolvedValueOnce(options('next'));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    await prefetchPasskeySignIn();
    await prefetchPasskeySignIn();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);
    await signInWithPasskey();
    await prefetchPasskeySignIn();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
  });

  it('a challenge too close to its expiry is not used: the tap fetches a fresh one', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    getPasskeyLoginOptions.mockResolvedValueOnce(options('old', 60_000)).mockResolvedValueOnce(options('fresh'));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    await prefetchPasskeySignIn();
    now += 60_000 - CHALLENGE_SAFETY_MARGIN_MS + 1;
    await signInWithPasskey();
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'fresh' } });
  });

  it('a tap while the prefetch is still in flight waits for it instead of fetching twice', async () => {
    const pre = deferred<unknown>();
    getPasskeyLoginOptions.mockImplementationOnce(() => pre.promise);
    startAuthentication.mockResolvedValue({ id: 'cred' });
    void prefetchPasskeySignIn();
    const button = signInWithPasskey();
    pre.resolve(options('pre'));
    await button;
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'pre' } });
  });

  it('a failed prefetch is silent; the tap falls back to fetching', async () => {
    getPasskeyLoginOptions.mockRejectedValueOnce(new Error('429')).mockResolvedValueOnce(options('fresh'));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    await expect(prefetchPasskeySignIn()).resolves.toBeUndefined();
    await signInWithPasskey();
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'fresh' } });
  });
});

describe('the button request: watchdog, Cancel, and how it failed', () => {
  it('ends a request the browser never answers at the challenge timeout plus grace, as timed_out', async () => {
    jest.useFakeTimers();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre', 60_000));
    startAuthentication.mockImplementation(() => new Promise(() => undefined));
    await prefetchPasskeySignIn();
    const button = signInWithPasskey().catch((e) => e);
    await jest.advanceTimersByTimeAsync(60_000 + WATCHDOG_GRACE_MS - 10);
    expect(reported()).toEqual(['button:started']);
    await jest.advanceTimersByTimeAsync(20);
    const err = await button;
    expect(passkeyOutcomeOf(err)).toBe('timed_out');
    expect(cancelCeremony).toHaveBeenCalled();
    expect(reported()).toEqual(['button:started', 'button:timed_out']);
  });

  it('the watchdog counts the prefetched challenge\'s age against its timeout', async () => {
    jest.useFakeTimers();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre', 120_000));
    startAuthentication.mockImplementation(() => new Promise(() => undefined));
    await prefetchPasskeySignIn();
    await jest.advanceTimersByTimeAsync(40_000);
    const button = signInWithPasskey().catch((e) => e);
    await jest.advanceTimersByTimeAsync(80_000 + WATCHDOG_GRACE_MS + 10);
    expect(passkeyOutcomeOf(await button)).toBe('timed_out');
  });

  it('Cancel ends the wait at once — even when the browser never settles — as cancelled_by_user', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre'));
    startAuthentication.mockImplementation(() => new Promise(() => undefined));
    await prefetchPasskeySignIn();
    const button = signInWithPasskey().catch((e) => e);
    await flush();
    void cancelPasskeyCeremony({ byUser: true });
    const err = await button;
    expect(passkeyOutcomeOf(err)).toBe('cancelled_by_user');
    expect((err as Error).name).toBe('AbortError');
    expect(reported()).toEqual(['button:started', 'button:cancelled_by_user']);
  });

  it('Cancel while the tap is still waiting for the autofill request to unwind stands the button down', async () => {
    const autofillCeremony = deferred<unknown>();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto')).mockResolvedValueOnce(options('pre'));
    startAuthentication.mockImplementationOnce(() => autofillCeremony.promise);
    cancelCeremony.mockImplementation(() => { setTimeout(() => autofillCeremony.reject(abortError()), 30); });
    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await prefetchPasskeySignIn();
    await flush();
    const button = signInWithPasskey().catch((e) => e);
    await flush();
    void cancelPasskeyCeremony({ byUser: true });
    expect(passkeyOutcomeOf(await button)).toBe('cancelled_by_user');
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await autofill;
  });

  it('a NotAllowedError inside a second of the request is not_allowed_fast: no sheet could have been shown', async () => {
    let now = 5_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    getPasskeyLoginOptions.mockResolvedValue(options('x'));
    startAuthentication.mockImplementationOnce(async () => { now += FAST_FAILURE_MS - 100; throw notAllowed(); });
    expect(passkeyOutcomeOf(await signInWithPasskey().catch((e) => e))).toBe('not_allowed_fast');

    startAuthentication.mockImplementationOnce(async () => { now += 4_000; throw notAllowed(); });
    expect(passkeyOutcomeOf(await signInWithPasskey().catch((e) => e))).toBe('not_allowed');
    expect(reported()).toEqual(['button:started', 'button:not_allowed_fast', 'button:started', 'button:not_allowed']);
  });

  it('a server refusal after the browser answered is reported as error', async () => {
    getPasskeyLoginOptions.mockResolvedValue(options('x'));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    completePasskeyLogin.mockResolvedValue({ success: false, message: 'Invalid credentials' });
    await expect(signInWithPasskey()).rejects.toThrow('Invalid credentials');
    expect(reported()).toEqual(['button:started', 'button:error']);
  });

  it('when the replaced request never unwinds, starts anyway after the settle cap and records settle_cap', async () => {
    jest.useFakeTimers();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto')).mockResolvedValueOnce(options('pre'));
    startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
    startAuthentication.mockImplementationOnce(async () => ({ id: 'cred' }));
    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await prefetchPasskeySignIn();
    await jest.advanceTimersByTimeAsync(0);
    const button = signInWithPasskey();
    await jest.advanceTimersByTimeAsync(1_900);
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(200);
    await button;
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    expect(reported()).toEqual(['autofill:started', 'autofill:aborted_superseded', 'button:settle_cap', 'button:started', 'button:succeeded']);
    await autofill;
  });
});

describe('step-up and enrolment share the one-request-at-a-time hand-off', () => {
  it('a step-up waits for the request in flight to end before asking the browser', async () => {
    const autofillCeremony = deferred<unknown>();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('auto'));
    getPasskeyStepUpOptions.mockResolvedValue(options('step'));
    verifyPasskeyStepUp.mockResolvedValue({ success: true, data: { stepUpToken: 'tok' } });
    startAuthentication.mockImplementationOnce(() => autofillCeremony.promise);
    startAuthentication.mockImplementationOnce(async () => ({ id: 'cred' }));
    cancelCeremony.mockImplementation(() => { setTimeout(() => autofillCeremony.reject(abortError()), 20); });

    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await flush();
    const stepUp = stepUpWithPasskey();
    await flush();
    await flush();
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await expect(stepUp).resolves.toBe('tok');
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    expect(reported()).toEqual(['autofill:started', 'autofill:aborted_superseded', 'stepup:started', 'stepup:succeeded']);
    await autofill;
  });

  it('enrolment asks the browser synchronously when nothing is in flight (it must stay inside the click), and reports', async () => {
    startRegistration.mockResolvedValue({ id: 'new' });
    verifyPasskeyRegistration.mockResolvedValue({ success: true, data: { passkey: { id: 'p1' } } });
    const done = finishPasskeyRegistration({ ceremonyId: 'reg', options: { challenge: 'reg' } as never, fetchedAt: Date.now() }, 'Laptop');
    // No await has happened yet: the browser was asked inside the caller's own tick.
    expect(startRegistration).toHaveBeenCalledTimes(1);
    await expect(done).resolves.toEqual({ passkey: { id: 'p1' } });
    expect(reported()).toEqual(['register:started', 'register:succeeded']);
  });

  // iPad: "Create passkey" spun forever. An earlier request was still open
  // (one Safari never unwinds), so the tap waited out the settle cap and only
  // then asked for the passkey — outside the click, and on top of the stuck
  // request: no sheet, and nothing to end the wait for minutes.
  it('enrolment never asks the browser after a wait: with a request still open, the tap ends it and asks for another tap', async () => {
    jest.useFakeTimers();
    getPasskeyStepUpOptions.mockResolvedValue(options('step'));
    startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
    const stuck = stepUpWithPasskey().catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);
    expect(startAuthentication).toHaveBeenCalledTimes(1);

    startRegistration.mockResolvedValue({ id: 'new' });
    verifyPasskeyRegistration.mockResolvedValue({ success: true, data: { passkey: { id: 'p1' } } });
    const pending = () => ({ ceremonyId: 'reg', options: { challenge: 'reg' } as never, fetchedAt: Date.now() });
    const first = finishPasskeyRegistration(pending(), 'Laptop').catch((e) => e);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(startRegistration).not.toHaveBeenCalled();
    const err = await first;
    expect(isPasskeyRetryTap(err)).toBe(true);
    // It never unwound: Safari keeps it, so another tap would sit on top of it — reload.
    expect(isPasskeyPromptStuck(err)).toBe(true);
    // One tap, one outcome: settle_cap marks a request that started, and none did.
    expect(reported()).toEqual(['stepup:started', 'stepup:aborted_superseded', 'register:retry_tap']);

    // Still stuck, another tap would hang on top of it exactly as before: it is
    // told so at once — no second settle-cap wait, and no browser request.
    const second = finishPasskeyRegistration(pending(), 'Laptop').catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);
    const again = await second;
    expect(isPasskeyPromptStuck(again)).toBe(true);
    expect(startRegistration).not.toHaveBeenCalled();
    expect(cancelCeremony).toHaveBeenCalledTimes(2);
    expect(reported()).toEqual(['stepup:started', 'stepup:aborted_superseded', 'register:retry_tap', 'register:retry_tap']);
    await stuck;
  });

  it('once a stuck request finally lets go, the next tap asks the browser inside its own click', async () => {
    jest.useFakeTimers();
    const earlier = deferred<unknown>();
    getPasskeyStepUpOptions.mockResolvedValue(options('step'));
    startAuthentication.mockImplementationOnce(() => earlier.promise);
    const prior = stepUpWithPasskey().catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);

    const pending = () => ({ ceremonyId: 'reg', options: { challenge: 'reg' } as never, fetchedAt: Date.now() });
    const first = finishPasskeyRegistration(pending(), 'Laptop').catch((e) => e);
    await jest.advanceTimersByTimeAsync(2_500);
    expect(isPasskeyPromptStuck(await first)).toBe(true);

    earlier.reject(abortError());
    await jest.advanceTimersByTimeAsync(0);
    startRegistration.mockResolvedValue({ id: 'new' });
    verifyPasskeyRegistration.mockResolvedValue({ success: true, data: { passkey: { id: 'p1' } } });
    const second = finishPasskeyRegistration(pending(), 'Laptop');
    expect(startRegistration).toHaveBeenCalledTimes(1);
    await expect(second).resolves.toEqual({ passkey: { id: 'p1' } });
    await prior;
  });

  it('a request that unwinds promptly asks for one more tap, without calling the prompt stuck', async () => {
    const earlier = deferred<unknown>();
    getPasskeyStepUpOptions.mockResolvedValue(options('step'));
    startAuthentication.mockImplementationOnce(() => earlier.promise);
    cancelCeremony.mockImplementation(() => { setTimeout(() => earlier.reject(abortError()), 20); });
    const prior = stepUpWithPasskey().catch((e) => e);
    await flush();

    const err = await finishPasskeyRegistration({ ceremonyId: 'reg', options: { challenge: 'reg' } as never, fetchedAt: Date.now() }, 'Laptop').catch((e) => e);
    expect(startRegistration).not.toHaveBeenCalled();
    expect(isPasskeyRetryTap(err)).toBe(true);
    expect(isPasskeyPromptStuck(err)).toBe(false);
    expect(reported()).toEqual(['stepup:started', 'stepup:aborted_superseded', 'register:retry_tap']);
    await prior;
  });

  it('fetching the enrolment challenge ends any request still open, so the Create passkey tap finds none', async () => {
    const earlier = deferred<unknown>();
    getPasskeyStepUpOptions.mockResolvedValue(options('step'));
    startAuthentication.mockImplementationOnce(() => earlier.promise);
    cancelCeremony.mockImplementation(() => { setTimeout(() => earlier.reject(abortError()), 20); });
    const prior = stepUpWithPasskey().catch((e) => e);
    await flush();

    getPasskeyRegistrationOptions.mockResolvedValue(options('reg'));
    const pending = await beginPasskeyRegistration('tok');
    expect(cancelCeremony).toHaveBeenCalled();

    startRegistration.mockResolvedValue({ id: 'new' });
    verifyPasskeyRegistration.mockResolvedValue({ success: true, data: { passkey: { id: 'p1' } } });
    const done = finishPasskeyRegistration(pending, 'Laptop');
    expect(startRegistration).toHaveBeenCalledTimes(1);
    await expect(done).resolves.toEqual({ passkey: { id: 'p1' } });
    await prior;
  });

  // The fetch's close could not end it (Safari kept it): the tap must not start
  // on top of it — that was the endless spinner — but say to reload, at once.
  it('a request the enrolment fetch could not close: the Create passkey tap says to reload instead of hanging on top of it', async () => {
    jest.useFakeTimers();
    getPasskeyStepUpOptions.mockResolvedValue(options('step'));
    startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
    const stuck = stepUpWithPasskey().catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);

    getPasskeyRegistrationOptions.mockResolvedValue(options('reg'));
    const ready = beginPasskeyRegistration('tok');
    await jest.advanceTimersByTimeAsync(2_500);
    const pending = await ready;

    const tap = finishPasskeyRegistration(pending, 'Laptop').catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);
    expect(isPasskeyPromptStuck(await tap)).toBe(true);
    expect(startRegistration).not.toHaveBeenCalled();
    await stuck;
  });

  it('a dismissed enrolment sheet is classified and reported like any other', async () => {
    startRegistration.mockRejectedValue(notAllowed());
    const err = await finishPasskeyRegistration({ ceremonyId: 'reg', options: { challenge: 'reg' } as never, fetchedAt: Date.now() }, 'Laptop').catch((e) => e);
    expect((err as Error).name).toBe('NotAllowedError');
    expect(passkeyOutcomeOf(err)).toBe('not_allowed_fast');
    expect(reported()).toEqual(['register:started', 'register:not_allowed_fast']);
  });
});

describe('the step-up challenge is fetched before the tap', () => {
  const stepUpReady = () => {
    verifyPasskeyStepUp.mockResolvedValue({ success: true, data: { stepUpToken: 'tok' } });
    startAuthentication.mockResolvedValue({ id: 'cred' });
  };

  it('with a prefetched challenge the tap asks the browser inside its own click — no request in between', async () => {
    stepUpReady();
    getPasskeyStepUpOptions.mockResolvedValue(options('pre'));
    await prefetchPasskeyStepUp();
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(1);
    const done = stepUpWithPasskey();
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await expect(done).resolves.toBe('tok');
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(1);
    expect(verifyPasskeyStepUp).toHaveBeenCalledWith(expect.objectContaining({ ceremonyId: 'pre' }));
  });

  it('is single-use: the next step-up fetches its own', async () => {
    stepUpReady();
    getPasskeyStepUpOptions.mockResolvedValueOnce(options('pre')).mockResolvedValueOnce(options('next'));
    await prefetchPasskeyStepUp();
    await stepUpWithPasskey();
    await stepUpWithPasskey();
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(2);
    expect(verifyPasskeyStepUp).toHaveBeenLastCalledWith(expect.objectContaining({ ceremonyId: 'next' }));
  });

  it('prefetching again while one is held costs no request', async () => {
    getPasskeyStepUpOptions.mockResolvedValue(options('pre'));
    await prefetchPasskeyStepUp();
    await prefetchPasskeyStepUp();
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(1);
  });

  it('a held challenge too close to expiry is not used: the tap fetches a fresh one', async () => {
    jest.useFakeTimers();
    stepUpReady();
    getPasskeyStepUpOptions.mockResolvedValueOnce(options('old')).mockResolvedValueOnce(options('fresh'));
    await prefetchPasskeyStepUp();
    jest.setSystemTime(Date.now() + 120_000 - CHALLENGE_SAFETY_MARGIN_MS + 1);
    await stepUpWithPasskey();
    expect(verifyPasskeyStepUp).toHaveBeenCalledWith(expect.objectContaining({ ceremonyId: 'fresh' }));
  });

  it('a dropped challenge (the dialog closed) is not used, and a failed prefetch is silent', async () => {
    stepUpReady();
    getPasskeyStepUpOptions.mockResolvedValueOnce(options('pre')).mockRejectedValueOnce(new Error('429')).mockResolvedValueOnce(options('tap'));
    await prefetchPasskeyStepUp();
    dropPrefetchedStepUp();
    await expect(prefetchPasskeyStepUp()).resolves.toBeUndefined();
    await stepUpWithPasskey();
    expect(verifyPasskeyStepUp).toHaveBeenCalledWith(expect.objectContaining({ ceremonyId: 'tap' }));
  });

  // Each options request spends the per-user step-up budget (5/min, shared with
  // every factor): a tap that lands while the prefetch is on its way uses it.
  it('a tap while the prefetch is still in flight waits for it instead of fetching a second challenge', async () => {
    stepUpReady();
    const pre = deferred<unknown>();
    getPasskeyStepUpOptions.mockImplementationOnce(() => pre.promise).mockResolvedValue(options('extra'));
    void prefetchPasskeyStepUp();
    const done = stepUpWithPasskey();
    await flush();
    expect(startAuthentication).not.toHaveBeenCalled();
    pre.resolve(options('pre'));
    await expect(done).resolves.toBe('tok');
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(1);
    expect(verifyPasskeyStepUp).toHaveBeenCalledWith(expect.objectContaining({ ceremonyId: 'pre' }));
  });

  // The dialog closed (perhaps on sign-out) while its prefetch was on its way:
  // what arrives belongs to nobody, and must not be handed to the next dialog.
  it('a prefetch still in flight when the dialog closes is disowned: its challenge is never used', async () => {
    stepUpReady();
    const pre = deferred<unknown>();
    getPasskeyStepUpOptions.mockImplementationOnce(() => pre.promise).mockResolvedValue(options('next'));
    const landed = prefetchPasskeyStepUp();
    dropPrefetchedStepUp();
    pre.resolve(options('orphan'));
    await landed;
    await prefetchPasskeyStepUp();
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(2);
    await stepUpWithPasskey();
    expect(verifyPasskeyStepUp).toHaveBeenCalledWith(expect.objectContaining({ ceremonyId: 'next' }));
  });

  it('a step-up cancelled while it waits for the prefetch fetches nothing more and never asks the browser', async () => {
    stepUpReady();
    const pre = deferred<unknown>();
    getPasskeyStepUpOptions.mockImplementationOnce(() => pre.promise);
    void prefetchPasskeyStepUp();
    const done = stepUpWithPasskey().catch((e) => e);
    await flush();
    void cancelPasskeyCeremony({ byUser: true });
    dropPrefetchedStepUp();
    pre.resolve(options('pre'));
    expect(passkeyOutcomeOf(await done)).toBe('cancelled_by_user');
    expect(getPasskeyStepUpOptions).toHaveBeenCalledTimes(1);
    expect(startAuthentication).not.toHaveBeenCalled();
  });
});

describe('which kind of challenge is asked for', () => {
  it('the autofill request asks for an autofill challenge; the button (and its prefetch) a button one', async () => {
    getPasskeyLoginOptions.mockResolvedValue(options('x'));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    await signInWithPasskey({ autofill: true });
    expect(getPasskeyLoginOptions).toHaveBeenLastCalledWith('autofill');
    await prefetchPasskeySignIn();
    expect(getPasskeyLoginOptions).toHaveBeenLastCalledWith('button');
    await signInWithPasskey();
    await signInWithPasskey();
    expect(getPasskeyLoginOptions).toHaveBeenLastCalledWith('button');
    expect(getPasskeyLoginOptions.mock.calls.map(([m]) => m)).toEqual(['autofill', 'button', 'button']);
  });
});

describe('a pre-fetched challenge that went stale while the page was away', () => {
  const show = (persisted: boolean) => {
    const e = new Event('pageshow');
    Object.defineProperty(e, 'persisted', { value: persisted });
    window.dispatchEvent(e);
  };
  const visible = () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('is replaced when the page comes back from the back/forward cache', async () => {
    let now = 9_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    getPasskeyLoginOptions.mockResolvedValueOnce(options('old', 60_000)).mockResolvedValueOnce(options('new', 60_000));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    await prefetchPasskeySignIn();
    now += 60_000;
    show(true);
    await flush();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
    await signInWithPasskey();
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'new' } });
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
  });

  it('is replaced when the tab becomes visible again near its expiry', async () => {
    let now = 9_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    getPasskeyLoginOptions.mockResolvedValueOnce(options('old', 60_000)).mockResolvedValueOnce(options('new', 60_000));
    await prefetchPasskeySignIn();
    now += 60_000 - CHALLENGE_SAFETY_MARGIN_MS + 1;
    visible();
    await flush();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
  });

  it('a fresh one is kept, a non-bfcache pageshow is ignored, and nothing is fetched when none was held', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre'));
    show(true);
    visible();
    await flush();
    expect(getPasskeyLoginOptions).not.toHaveBeenCalled();
    await prefetchPasskeySignIn();
    show(false);
    show(true);
    visible();
    await flush();
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);
  });
});

describe('review fixes: cancelling, timing out and refreshing every ceremony', () => {
  const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('a step-up cancelled while its challenge is being fetched never asks the browser', async () => {
    const stepOptions = deferred<unknown>();
    getPasskeyStepUpOptions.mockImplementationOnce(() => stepOptions.promise);
    const stepUp = stepUpWithPasskey().catch((e) => e);
    await flush();
    void cancelPasskeyCeremony({ byUser: true });
    stepOptions.resolve(options('step'));
    const err = await stepUp;
    expect((err as Error).name).toBe('AbortError');
    expect(passkeyOutcomeOf(err)).toBe('cancelled_by_user');
    expect(startAuthentication).not.toHaveBeenCalled();
    expect(reported()).toEqual([]);
  });

  it('a step-up the browser never answers ends at its challenge timeout plus grace, as timed_out', async () => {
    jest.useFakeTimers();
    getPasskeyStepUpOptions.mockResolvedValue(options('step', 60_000));
    startAuthentication.mockImplementation(() => new Promise(() => undefined));
    const stepUp = stepUpWithPasskey().catch((e) => e);
    await jest.advanceTimersByTimeAsync(60_000 + WATCHDOG_GRACE_MS + 10);
    expect(passkeyOutcomeOf(await stepUp)).toBe('timed_out');
    expect(reported()).toEqual(['stepup:started', 'stepup:timed_out']);
  });

  it('tells the browser how long the challenge has left, so it gives up when the server would', async () => {
    let now = 2_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    getPasskeyLoginOptions.mockResolvedValueOnce(options('pre', 120_000));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    await prefetchPasskeySignIn();
    now += 40_000;
    await signInWithPasskey();
    expect(startAuthentication.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'pre', timeout: 80_000 } });

    startRegistration.mockResolvedValue({ id: 'new' });
    verifyPasskeyRegistration.mockResolvedValue({ success: true, data: { passkey: { id: 'p1' } } });
    await finishPasskeyRegistration({ ceremonyId: 'reg', options: { challenge: 'reg', timeout: 120_000 } as never, fetchedAt: now - 30_000 }, 'Laptop');
    expect(startRegistration.mock.calls[0]?.[0]).toMatchObject({ optionsJSON: { challenge: 'reg', timeout: 90_000 } });
  });

  it('a NotAllowedError once the browser\'s timeout has run out is timed_out, not "no passkey was used"', async () => {
    let now = 3_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    getPasskeyLoginOptions.mockResolvedValue(options('x', 60_000));
    startAuthentication.mockImplementationOnce(async () => { now += 60_000; throw notAllowed(); });
    expect(passkeyOutcomeOf(await signInWithPasskey().catch((e) => e))).toBe('timed_out');
  });

  it('an enrolment whose challenge is (nearly) expired is refused before the browser can create an orphan passkey', async () => {
    const pending = { ceremonyId: 'reg', options: { challenge: 'reg', timeout: 120_000 } as never, fetchedAt: Date.now() - 120_000 + CHALLENGE_SAFETY_MARGIN_MS - 1 };
    const err = await finishPasskeyRegistration(pending, 'Laptop').catch((e) => e);
    expect(isPasskeyChallengeExpired(err)).toBe(true);
    expect(startRegistration).not.toHaveBeenCalled();
    expect(reported()).toEqual([]);
  });

  it('replaces a waiting autofill request before its challenge expires, without ending the sign-in', async () => {
    jest.useFakeTimers();
    setVisibility('visible');
    getPasskeyLoginOptions.mockResolvedValueOnce(options('a1', 60_000)).mockResolvedValueOnce(options('a2', 60_000));
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    startAuthentication.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    cancelCeremony.mockImplementation(() => { first.reject(abortError()); });
    let done = false;
    const autofill = signInWithPasskey({ autofill: true }).then(() => { done = true; });
    await jest.advanceTimersByTimeAsync(0);
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000 - CHALLENGE_SAFETY_MARGIN_MS - 10);
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(20);
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    expect(startAuthentication.mock.calls[1]?.[0]).toMatchObject({ optionsJSON: { challenge: 'a2' }, useBrowserAutofill: true });
    expect(done).toBe(false);
    second.resolve({ id: 'cred' });
    await autofill;
    expect(completePasskeyLogin).toHaveBeenCalledWith({ ceremonyId: 'a2', response: { id: 'cred' } });
    expect(reported()).toEqual(['autofill:started', 'autofill:aborted_superseded', 'autofill:started', 'autofill:succeeded']);
  });

  it('a hidden tab ends the expiring autofill request on time, and re-arms only once it is visible again', async () => {
    jest.useFakeTimers();
    setVisibility('hidden');
    getPasskeyLoginOptions.mockResolvedValueOnce(options('a1', 60_000)).mockResolvedValueOnce(options('a2', 60_000));
    const first = deferred<unknown>();
    startAuthentication.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => new Promise(() => undefined));
    cancelCeremony.mockImplementation(() => { first.reject(abortError()); });
    void signInWithPasskey({ autofill: true }).catch(() => undefined);
    await jest.advanceTimersByTimeAsync(60_000 - CHALLENGE_SAFETY_MARGIN_MS + 10);
    // Ended before the browser's own timeout could end it unnoticed…
    expect(cancelCeremony).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(120_000);
    // …but nothing new is fetched for a tab nobody is looking at.
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await jest.advanceTimersByTimeAsync(0);
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(2);
    expect(startAuthentication).toHaveBeenCalledTimes(2);
  });

  it('a parked autofill re-arm stands down at once when the page cancels — it does not wait for the tab to show', async () => {
    jest.useFakeTimers();
    setVisibility('hidden');
    getPasskeyLoginOptions.mockResolvedValueOnce(options('a1', 60_000));
    const first = deferred<unknown>();
    startAuthentication.mockImplementationOnce(() => first.promise);
    cancelCeremony.mockImplementation(() => { first.reject(abortError()); });
    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await jest.advanceTimersByTimeAsync(60_000);
    void cancelPasskeyCeremony();
    await jest.advanceTimersByTimeAsync(0);
    expect(passkeyOutcomeOf(await autofill)).toBe('aborted_superseded');
    expect(getPasskeyLoginOptions).toHaveBeenCalledTimes(1);
    setVisibility('visible');
  });

  it('arming autofill again while one waits replaces it cleanly: no settle-cap wait, no misclassified ending', async () => {
    jest.useFakeTimers();
    getPasskeyLoginOptions.mockResolvedValueOnce(options('a1')).mockResolvedValueOnce(options('a2'));
    const first = deferred<unknown>();
    startAuthentication.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => new Promise(() => undefined));
    cancelCeremony.mockImplementation(() => { setTimeout(() => first.reject(abortError()), 5); });
    const one = signInWithPasskey({ autofill: true }).catch((e) => e);
    await jest.advanceTimersByTimeAsync(0);
    void signInWithPasskey({ autofill: true }).catch(() => undefined);
    await jest.advanceTimersByTimeAsync(50);
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    expect(passkeyOutcomeOf(await one)).toBe('aborted_superseded');
    expect(reported()).toEqual(['autofill:started', 'autofill:aborted_superseded', 'autofill:started']);
  });

  it('cancelPasskeyAutofill ends only an autofill request — never the button\'s', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('a1')).mockResolvedValueOnce(options('b1'));
    const auto = deferred<unknown>();
    startAuthentication.mockImplementationOnce(() => auto.promise).mockImplementationOnce(() => new Promise(() => undefined));
    cancelCeremony.mockImplementation(() => { auto.reject(abortError()); });
    const autofill = signInWithPasskey({ autofill: true }).catch((e) => e);
    await flush();
    await cancelPasskeyAutofill();
    expect(passkeyOutcomeOf(await autofill)).toBe('aborted_superseded');

    void signInWithPasskey().catch(() => undefined);
    await flush();
    await flush();
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    cancelCeremony.mockClear();
    await cancelPasskeyAutofill();
    expect(cancelCeremony).not.toHaveBeenCalled();
    expect(reported()).toEqual(['autofill:started', 'autofill:aborted_superseded', 'button:started']);
  });

  it('a refusal by the server after the browser answered is tagged error; a failed challenge fetch is not tagged', async () => {
    getPasskeyLoginOptions.mockResolvedValueOnce(options('x')).mockRejectedValueOnce(new Error('network'));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    completePasskeyLogin.mockResolvedValue({ success: false, message: 'Invalid credentials' });
    const refused = await signInWithPasskey({ autofill: true }).catch((e) => e);
    expect(passkeyOutcomeOf(refused)).toBe('error');
    expect(passkeyNeverStarted(refused)).toBe(false);
    const unfetched = await signInWithPasskey({ autofill: true }).catch((e) => e);
    expect(passkeyOutcomeOf(unfetched)).toBeUndefined();
    expect(passkeyNeverStarted(unfetched)).toBe(true);
  });
});
