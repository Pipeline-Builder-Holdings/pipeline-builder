// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The three passkey ceremonies, each as one call.
 *
 * Every ceremony is the same shape — ask the server for a challenge, hand it to
 * the browser, send the authenticator's reply back — so it lives here once
 * rather than in each of the three components that need it. Components import
 * from this module and never touch `@simplewebauthn/browser` directly, which
 * also keeps the library out of every test that renders one of them.
 *
 * Errors are left as the browser threw them: `webauthnErrorMessage`
 * (lib/webauthn.ts) is what decides whether the user sees anything, and a
 * cancelled prompt must stay silent.
 */

import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import api from './api';
import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import type { Passkey } from '@/types';

export {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
} from '@simplewebauthn/browser';

/**
 * The WebAuthn request this page has outstanding, if any, and a counter that
 * moves every time a ceremony is started or cancelled. Only one request may be
 * outstanding per page, so a sign-in that finds the counter moved while it was
 * fetching its challenge has been superseded and stands down.
 */
let inFlight: Promise<unknown> | null = null;
let generation = 0;

/** Upper bound on waiting for an aborted request to unwind. */
const SETTLE_CAP_MS = 2_000;

function abortError(): Error {
  return Object.assign(new Error('The passkey request was replaced by another one'), { name: 'AbortError' });
}

/** Resolve once `p` has settled (either way), or after `SETTLE_CAP_MS`. */
function settled(p: Promise<unknown> | null): Promise<void> {
  if (!p) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SETTLE_CAP_MS);
    void p.then(() => undefined, () => undefined).then(() => { clearTimeout(timer); resolve(); });
  });
}

/** Hand `p` to the browser as THE outstanding request, cleared once it settles. */
function track<T>(p: Promise<T>): Promise<T> {
  inFlight = p;
  const clear = () => { if (inFlight === p) inFlight = null; };
  void p.then(clear, clear);
  return p;
}

/**
 * Cancel whatever ceremony is in flight, resolving once it has actually ended.
 *
 * Only one WebAuthn request can be outstanding per page, so the autofill
 * request the sign-in page starts on mount has to be torn down before anything
 * else — submitting a password, or clicking the explicit passkey button — can
 * start its own. The abort lands asynchronously, and Safari leaves a new modal
 * request started on top of a still-unwinding conditional one waiting with no
 * sheet, so callers that start a request next must await this.
 */
export function cancelPasskeyCeremony(): Promise<void> {
  generation += 1;
  WebAuthnAbortService.cancelCeremony();
  return settled(inFlight);
}

/** A registration challenge, fetched and waiting for the browser ceremony. */
export interface PendingPasskeyRegistration {
  ceremonyId: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}

/**
 * Enrolment, step 1: fetch the registration challenge. `stepUpToken` comes from
 * a StepUpModal — the server gates the challenge on it, so an account without a
 * password earns it by re-authenticating with its own provider.
 *
 * Split from step 2 because `navigator.credentials.create()` must run inside a
 * fresh user gesture. After a step-up (a typed password, a popup, another
 * WebAuthn prompt) plus this fetch, Safari no longer counts the original click
 * and refuses the ceremony with NotAllowedError — so the caller shows an
 * explicit "Create passkey" button and runs step 2 from ITS click.
 */
export async function beginPasskeyRegistration(stepUpToken?: string): Promise<PendingPasskeyRegistration> {
  const optionsRes = await api.getPasskeyRegistrationOptions(stepUpToken);
  const pending = optionsRes.data;
  if (!pending) throw new Error(optionsRes.message || 'Could not start passkey registration');
  return pending;
}

/** Enrolment, step 2 — call it from a click handler: the browser ceremony, then
 *  storing the new credential. */
export async function finishPasskeyRegistration(
  pending: PendingPasskeyRegistration,
  name: string,
): Promise<{ passkey: Passkey; recoveryCodes?: string[] }> {
  const response = await startRegistration({ optionsJSON: pending.options });

  const verified = await api.verifyPasskeyRegistration({ ceremonyId: pending.ceremonyId, response, name });
  if (!verified.data?.passkey) throw new Error(verified.message || 'Could not register the passkey');
  // The account's recovery codes ride along — once — when this passkey is its
  // FIRST second factor.
  return { passkey: verified.data.passkey, ...(verified.data.recoveryCodes?.length ? { recoveryCodes: verified.data.recoveryCodes } : {}) };
}

/** Earn a step-up token with a passkey. Same token the password path issues. */
export async function stepUpWithPasskey(): Promise<string> {
  const optionsRes = await api.getPasskeyStepUpOptions();
  const pending = optionsRes.data;
  if (!pending) throw new Error(optionsRes.message || 'Could not start passkey confirmation');

  const response = await startAuthentication({ optionsJSON: pending.options });

  const verified = await api.verifyPasskeyStepUp({ ceremonyId: pending.ceremonyId, response });
  if (!verified.data?.stepUpToken) throw new Error(verified.message || 'Could not confirm with that passkey');
  return verified.data.stepUpToken;
}

/**
 * Sign in with a passkey, either from the explicit button or from the browser's
 * autofill dropdown (`autofill: true` — "conditional UI", which waits silently
 * until the person picks a credential instead of opening a modal).
 *
 * Resolves once the session is established (the API client has applied the
 * tokens); the caller refreshes the profile and navigates.
 */
export async function signInWithPasskey(opts: { autofill?: boolean } = {}): Promise<void> {
  const autofill = opts.autofill === true;
  let optionsRes: Awaited<ReturnType<typeof api.getPasskeyLoginOptions>>;
  let mine: number;
  if (autofill) {
    // Waits silently in the dropdown; anything started meanwhile replaces it.
    mine = ++generation;
    optionsRes = await api.getPasskeyLoginOptions();
  } else {
    // The button replaces any waiting autofill request: abort it and fetch this
    // challenge together, then start only once that request has ended — so the
    // tap is one round trip from the browser's sheet, and the two never overlap.
    [optionsRes] = await Promise.all([api.getPasskeyLoginOptions(), cancelPasskeyCeremony()]);
    mine = ++generation;
  }
  const pending = optionsRes.data;
  if (!pending) throw new Error(optionsRes.message || 'Passkey sign-in is unavailable');
  // Superseded while fetching (the button was pressed, or the page cancelled):
  // starting now would abort the request that replaced this one.
  if (mine !== generation) throw abortError();

  const response = await track(startAuthentication({
    optionsJSON: pending.options,
    useBrowserAutofill: autofill,
  }));

  const result = await api.completePasskeyLogin({ ceremonyId: pending.ceremonyId, response });
  if (!result.success) throw new Error(result.message || 'Passkey sign-in failed');
}
