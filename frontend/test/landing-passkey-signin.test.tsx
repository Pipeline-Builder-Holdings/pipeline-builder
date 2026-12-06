// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Passkey sign-in on the landing page.
 *
 * Two things carry the feature: the identifier field declares
 * `autocomplete="username webauthn"` (without it the browser never offers a
 * passkey in its dropdown), and a conditional-UI ceremony is armed on mount — but
 * ONLY where the browser supports it, since `startAuthentication` with autofill
 * throws outright otherwise.
 *
 * Only one WebAuthn request may be in flight per page, so every other sign-in
 * path has to abort the waiting one first; that is asserted here because getting
 * it wrong makes password sign-in fail on exactly the browsers that support
 * passkeys best.
 *
 * Around the explicit button: its challenge is fetched ahead of a tap only on
 * intent (hovered, focused, pressed, or on screen once the page is idle — never
 * merely because the page loaded), and again when focus returns to it after an
 * attempt; while it waits the card says so and offers Cancel; a failure
 * the person did not choose says what happened (the prompt never opened, or no
 * passkey was used) while their own Cancel stays silent; and after any attempt
 * that did not sign in — button or password — the autofill request is armed
 * again, so passkeys come back to the email field's suggestions.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';

const login = jest.fn<AnyFn>();
const loginWithPasskey = jest.fn<AnyFn>();
// What `useAuth` hands out as `loginWithPasskey` — a test swaps in a new
// identity (as a re-created callback would be) to check nothing re-arms on it.
let loginWithPasskeyRef: AnyFn = loginWithPasskey;
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ login, loginWithPasskey: loginWithPasskeyRef, isSubmitting: false })));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ query: {}, push: jest.fn<AnyFn>() })));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listOAuthProviders: jest.fn<AnyFn>().mockResolvedValue({ data: { providers: [] } }),
    // Domain SSO discovery runs off the identifier field; nothing here is federated.
    discoverSso: jest.fn<AnyFn>().mockResolvedValue({ data: { sso: false } }),
  },
}));
// The marketing sections below the fold animate on scroll, which jsdom has no
// viewport for; the sign-in card is what this suite is about.

let supportsWebAuthn = true;
let supportsAutofill = true;
// WEBAUTHN_AUTOFILL_ENABLED, as `/config` delivers it (undefined: not loaded yet).
let passkeyAutofill: boolean | undefined = true;
jest.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ passkeyAutofill }) }));
const cancelPasskeyCeremony = jest.fn<AnyFn>();
const cancelPasskeyAutofill = jest.fn<AnyFn>();
const prefetchPasskeySignIn = jest.fn<AnyFn>();
jest.mock('@/lib/passkeys', () => ({
  __esModule: true,
  browserSupportsWebAuthn: () => supportsWebAuthn,
  browserSupportsWebAuthnAutofill: async () => supportsAutofill,
  cancelPasskeyCeremony: (...a: unknown[]) => cancelPasskeyCeremony(...a),
  cancelPasskeyAutofill: (...a: unknown[]) => cancelPasskeyAutofill(...a),
  prefetchPasskeySignIn: (...a: unknown[]) => prefetchPasskeySignIn(...a),
  // The real module tags its errors; here a rejection carries `outcome` itself.
  passkeyOutcomeOf: (err: unknown) => (err as { outcome?: string } | null)?.outcome,
  passkeyNeverStarted: (err: unknown) => (err as { neverStarted?: boolean } | null)?.neverStarted === true,
}));

/** A ceremony failure the way lib/passkeys.ts throws it: the browser's error, tagged with how it went. */
const failed = (name: string, outcome?: string) => Object.assign(new Error(name), { name, outcome });
const autofillCalls = () => loginWithPasskey.mock.calls.filter(([o]) => (o as { autofill?: boolean } | undefined)?.autofill === true).length;

import LandingPage from '../src/components/landing/LandingPage';

// The page's nav reads the colour-scheme media query on mount; jsdom has none.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

const renderPage = async () => {
  await act(async () => { render(<LandingPage />); });
};

beforeEach(() => {
  jest.clearAllMocks();
  supportsWebAuthn = true;
  supportsAutofill = true;
  passkeyAutofill = true;
  loginWithPasskeyRef = loginWithPasskey;
  // `login` now resolves with WHAT happened — a session, or a pending second factor.
  login.mockResolvedValue({ status: 'complete' });
  // Autofill waits for the person to pick a credential; it never resolves on its own.
  loginWithPasskey.mockImplementation(() => new Promise(() => undefined));
});

describe('landing page — passkey sign-in', () => {
  it('declares the webauthn autocomplete token on the identifier field', async () => {
    await renderPage();
    expect(screen.getByLabelText('Email or username')).toHaveAttribute('autocomplete', 'username webauthn');
  });

  it('arms the autofill ceremony on mount when the browser supports conditional UI', async () => {
    await renderPage();
    await waitFor(() => expect(loginWithPasskey).toHaveBeenCalledWith({ autofill: true }));
  });

  it('does not arm autofill when the browser lacks conditional UI, but still offers the button', async () => {
    supportsAutofill = false;
    await renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: /sign in with a passkey/i })).toBeInTheDocument());
    expect(loginWithPasskey).not.toHaveBeenCalled();
  });

  it('offers no passkey affordance at all without WebAuthn', async () => {
    supportsWebAuthn = false;
    await renderPage();
    expect(screen.queryByRole('button', { name: /sign in with a passkey/i })).not.toBeInTheDocument();
    expect(loginWithPasskey).not.toHaveBeenCalled();
  });

  it('signs in through the explicit button (which replaces the waiting autofill request itself — see passkey-ceremonies.test.ts)', async () => {
    await renderPage();
    loginWithPasskey.mockResolvedValue(undefined);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(loginWithPasskey).toHaveBeenLastCalledWith();
  });

  it('aborts the pending ceremony when a password is submitted', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Email or username'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'hunter2' } });
    cancelPasskeyCeremony.mockClear();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^sign in$/i })); });
    expect(cancelPasskeyCeremony).toHaveBeenCalled();
    expect(login).toHaveBeenCalledWith('ada@example.com', 'hunter2');
  });

  it('stays silent when the autofill request ends without a passkey', async () => {
    loginWithPasskey.mockRejectedValueOnce(failed('NotAllowedError', 'not_allowed'));
    await renderPage();
    await waitFor(() => expect(loginWithPasskey).toHaveBeenCalledWith({ autofill: true }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['not_allowed_fast', 'NotAllowedError', 'Couldn\'t open the passkey prompt — tap again.'],
    ['not_allowed', 'NotAllowedError', 'No passkey was used. Try again, or sign in with your password.'],
    ['timed_out', 'TimeoutError', 'Passkey sign-in timed out — try again.'],
  ])('says what happened when the button\'s request ends as %s', async (outcome, name, message) => {
    await renderPage();
    loginWithPasskey.mockRejectedValueOnce(failed(name, outcome));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it.each(['cancelled_by_user', 'aborted_superseded'])('stays silent when the button\'s request ends as %s', async (outcome) => {
    await renderPage();
    loginWithPasskey.mockRejectedValueOnce(failed('AbortError', outcome));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a real passkey failure', async () => {
    await renderPage();
    loginWithPasskey.mockRejectedValue(new Error('Invalid credentials'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
  });
});

describe('landing page — the passkey button\'s waits', () => {
  it('does not fetch the button\'s challenge just because the page loaded', async () => {
    await renderPage();
    expect(prefetchPasskeySignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['hovered', (el: HTMLElement) => fireEvent.pointerEnter(el)],
    ['focused', (el: HTMLElement) => fireEvent.focus(el)],
    ['pressed', (el: HTMLElement) => fireEvent.pointerDown(el)],
  ])('fetches it once the passkey button is %s', async (_how, act_) => {
    await renderPage();
    act_(screen.getByRole('button', { name: /sign in with a passkey/i }));
    expect(prefetchPasskeySignIn).toHaveBeenCalled();
  });

  it('fetches it once the browser is idle, if the button is on screen', async () => {
    const observed: Element[] = [];
    let report!: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void;
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor(cb: typeof report) { report = cb; }
      observe(el: Element) { observed.push(el); }
      disconnect() { /* nothing */ }
    };
    (window as unknown as { requestIdleCallback: unknown }).requestIdleCallback = (cb: () => void) => { cb(); return 1; };
    (window as unknown as { cancelIdleCallback: unknown }).cancelIdleCallback = () => undefined;
    try {
      await renderPage();
      const button = screen.getByRole('button', { name: /sign in with a passkey/i });
      expect(observed).toContain(button);
      expect(prefetchPasskeySignIn).not.toHaveBeenCalled();
      await act(async () => { report([{ isIntersecting: true, target: button }]); });
      expect(prefetchPasskeySignIn).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
      delete (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback;
      delete (window as unknown as { cancelIdleCallback?: unknown }).cancelIdleCallback;
    }
  });

  it('never fetches one without WebAuthn', async () => {
    supportsWebAuthn = false;
    await renderPage();
    expect(prefetchPasskeySignIn).not.toHaveBeenCalled();
  });

  it('shows the wait with a Cancel button that ends it — silently — and returns focus to the passkey button', async () => {
    await renderPage();
    let reject!: (e: unknown) => void;
    loginWithPasskey.mockImplementationOnce(() => new Promise((_, rej) => { reject = rej; }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });

    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your passkey…');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();

    cancelPasskeyCeremony.mockImplementationOnce(async () => { reject(failed('AbortError', 'cancelled_by_user')); });
    await act(async () => { fireEvent.click(cancel); });
    expect(cancelPasskeyCeremony).toHaveBeenLastCalledWith({ byUser: true });
    await waitFor(() => expect(screen.queryByText('Waiting for your passkey…')).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in with a passkey/i })).toHaveFocus();
  });

  it('after a button attempt that did not sign in, fetches the next challenge and re-arms autofill', async () => {
    await renderPage();
    await waitFor(() => expect(autofillCalls()).toBe(1));
    loginWithPasskey.mockRejectedValueOnce(failed('NotAllowedError', 'not_allowed'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    await waitFor(() => expect(autofillCalls()).toBe(2));
    expect(prefetchPasskeySignIn).toHaveBeenCalledTimes(1);
  });

  it('re-arms autofill after a failed password attempt', async () => {
    await renderPage();
    await waitFor(() => expect(autofillCalls()).toBe(1));
    login.mockRejectedValueOnce(new Error('Invalid credentials'));
    fireEvent.change(screen.getByLabelText('Email or username'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^sign in$/i })); });
    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
    await waitFor(() => expect(autofillCalls()).toBe(2));
  });

  it('does not re-arm when the autofill request itself ends (no loop), nor without conditional UI', async () => {
    loginWithPasskey.mockRejectedValueOnce(failed('NotAllowedError', 'not_allowed'));
    await renderPage();
    await waitFor(() => expect(autofillCalls()).toBe(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(autofillCalls()).toBe(1);

    jest.clearAllMocks();
    supportsAutofill = false;
    await renderPage();
    loginWithPasskey.mockRejectedValueOnce(failed('NotAllowedError', 'not_allowed'));
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /sign in with a passkey/i }).at(-1)!); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(autofillCalls()).toBe(0);
  });

  it('does not re-arm once the page has gone', async () => {
    let reject!: (e: unknown) => void;
    await act(async () => { render(<LandingPage />); });
    await waitFor(() => expect(autofillCalls()).toBe(1));
    loginWithPasskey.mockImplementationOnce(() => new Promise((_, rej) => { reject = rej; }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    cleanup();
    await act(async () => { reject(failed('NotAllowedError', 'not_allowed')); await new Promise((r) => setTimeout(r, 20)); });
    expect(autofillCalls()).toBe(1);
  });
});

describe('landing page — the autofill kill switch (WEBAUTHN_AUTOFILL_ENABLED)', () => {
  it('arms no autofill request when the deployment turned it off — the button still signs in', async () => {
    passkeyAutofill = false;
    await renderPage();
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(autofillCalls()).toBe(0);
    loginWithPasskey.mockResolvedValue(undefined);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(loginWithPasskey).toHaveBeenLastCalledWith();
  });

  it('waits for the deployment\'s answer before arming', async () => {
    passkeyAutofill = undefined;
    await renderPage();
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(autofillCalls()).toBe(0);
  });
});

describe('landing page — what a failed button sign-in says, and where to get help', () => {
  it('says a security key needs a PIN when the browser says so', async () => {
    await renderPage();
    // The real lib/webauthn reads the message; this one names user verification.
    loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('User verification is required'), { name: 'NotAllowedError', outcome: 'not_allowed_fast' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(await screen.findByText('This security key needs a PIN set up to sign in.')).toBeInTheDocument();
  });

  it('says passkey sign-in is busy when the server refuses a new ceremony', async () => {
    await renderPage();
    loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('Too many passkey requests are in progress. Try again shortly.'), { code: 'WEBAUTHN_BUSY', statusCode: 503 }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    expect(await screen.findByText('Passkey sign-in is busy — try again shortly.')).toBeInTheDocument();
  });

  it('offers passkey troubleshooting next to the message, opening the help in place', async () => {
    await renderPage();
    loginWithPasskey.mockRejectedValueOnce(failed('NotAllowedError', 'not_allowed'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /sign in with a passkey/i })); });
    const help = await screen.findByRole('button', { name: 'Passkey troubleshooting' });
    expect(help).toHaveAttribute('aria-expanded', 'false');
    await act(async () => { fireEvent.click(help); });
    expect(help).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(help.getAttribute('aria-controls') ?? '');
    expect(panel).not.toBeNull();
    await waitFor(() => expect(panel).toHaveTextContent(/password/i));
  });

  it('offers no troubleshooting link for a non-passkey error', async () => {
    await renderPage();
    login.mockRejectedValueOnce(new Error('Invalid credentials'));
    fireEvent.change(screen.getByLabelText('Email or username'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^sign in$/i })); });
    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Passkey troubleshooting' })).not.toBeInTheDocument();
  });
});

describe('landing page — review fixes around the autofill request', () => {
  it('a failure before the browser was asked (the challenge fetch) is silent — nobody asked for that request', async () => {
    loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('Could not reach the server. Check your connection and try again.'), { neverStarted: true }));
    await renderPage();
    await waitFor(() => expect(autofillCalls()).toBe(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a server refusal after a passkey was picked from the dropdown is shown', async () => {
    loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('That passkey is not registered'), { outcome: 'error' }));
    await renderPage();
    expect(await screen.findByText('That passkey is not registered')).toBeInTheDocument();
  });

  it('an incomplete password form is refused without touching the autofill request', async () => {
    await renderPage();
    await waitFor(() => expect(autofillCalls()).toBe(1));
    cancelPasskeyCeremony.mockClear();
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: /^sign in$/i }).closest('form')!); });
    expect(await screen.findByText('Enter your email and password')).toBeInTheDocument();
    expect(cancelPasskeyCeremony).not.toHaveBeenCalled();
    expect(autofillCalls()).toBe(1);
  });

  it('does not arm a second autofill request when useAuth hands out a new callback', async () => {
    const view = render(<LandingPage />);
    await waitFor(() => expect(autofillCalls()).toBe(1));
    loginWithPasskeyRef = (...a: unknown[]) => loginWithPasskey(...a);
    await act(async () => { view.rerender(<LandingPage />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(autofillCalls()).toBe(1);
  });

  it('ends an armed autofill request when the deployment turns autofill off', async () => {
    const view = render(<LandingPage />);
    await waitFor(() => expect(autofillCalls()).toBe(1));
    passkeyAutofill = false;
    await act(async () => { view.rerender(<LandingPage />); });
    expect(cancelPasskeyAutofill).toHaveBeenCalled();
  });

  it('re-arms autofill when the page comes back from the back/forward cache', async () => {
    await renderPage();
    await waitFor(() => expect(autofillCalls()).toBe(1));
    const e = new Event('pageshow');
    Object.defineProperty(e, 'persisted', { value: true });
    await act(async () => { window.dispatchEvent(e); });
    await waitFor(() => expect(autofillCalls()).toBe(2));
  });
});

describe('landing page — mobile menu', () => {
  it('says whether the menu is open, and names the menu it controls', async () => {
    await renderPage();
    const toggle = screen.getByRole('button', { name: 'Menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const menu = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(menu).not.toBeNull();
    expect(menu).toHaveTextContent('Browse plugins');
  });
});
