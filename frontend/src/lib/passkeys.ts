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
 * ONE REQUEST AT A TIME. A page may have only one WebAuthn request outstanding,
 * and every ceremony here — sign-in (autofill and button), step-up, enrolment —
 * goes through the same hand-off: whatever is in flight is aborted and allowed
 * to finish unwinding (capped at {@link SETTLE_CAP_MS}) before the next request
 * is made. Safari leaves a request started on top of a still-unwinding one
 * waiting with no sheet, which looked like an endless spinner.
 *
 * Errors are left as the browser threw them, tagged with how the ceremony went
 * ({@link passkeyOutcomeOf}). `webauthnErrorMessage` (lib/webauthn.ts) decides
 * what a person sees for most callers; the sign-in button reads the outcome to
 * tell "the prompt never opened" from "no passkey was used". Every outcome is
 * also reported (lib/telemetry/passkey.ts), because the failures that matter
 * most here never reach a server.
 */

import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import api from './api';
import { reportPasskeyOutcome } from './telemetry/passkey';
import type { PasskeyMode, PasskeyOutcome } from './telemetry/passkey';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { Passkey } from '@/types';

export type { PasskeyOutcome } from './telemetry/passkey';

export {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
} from '@simplewebauthn/browser';

/** Upper bound on waiting for an aborted request to unwind; past it the next one starts anyway. */
const SETTLE_CAP_MS = 2_000;
/**
 * The platform's default challenge lifetime (`WEBAUTHN_CHALLENGE_TTL_MS`). The
 * server sends it as `options.timeout`; this is only the fallback for options
 * that carry none.
 */
const DEFAULT_CHALLENGE_TTL_MS = 120_000;
/** A pre-fetched challenge is used only while at least this much of its life remains. */
export const PREFETCH_SAFETY_MARGIN_MS = 30_000;
/** The button's watchdog fires this long after its challenge expires — past the browser's own timeout. */
export const WATCHDOG_GRACE_MS = 2_000;
/**
 * A NotAllowedError this soon after the browser was asked came before any sheet
 * could have been shown — nobody dismissed it; the browser refused to open it.
 * Measured from the browser call, not the tap: with a pre-fetched challenge the
 * two coincide, and without one the fetch in between proves nothing either way.
 */
export const FAST_FAILURE_MS = 1_000;

/** Why a ceremony was ended from this side. */
type StopReason = 'user' | 'superseded' | 'timeout';

/**
 * The browser request this page has outstanding, if any — kept until it has
 * actually settled, even after its caller stopped waiting for it, because the
 * next request must not start on top of it.
 */
let inFlight: Promise<unknown> | null = null;
/** The caller-side wait for that request: stopping it ends the wait at once. */
let active: { stop: (reason: StopReason) => void } | null = null;
/**
 * Moves every time a ceremony is started or cancelled. A ceremony that finds it
 * moved while it was fetching or waiting has been superseded, and stands down.
 */
let generation = 0;
/** Why the generation last moved through a cancel — what a stood-down ceremony reports. */
let lastStop: StopReason = 'superseded';

/** How each thrown ceremony error went. A WeakMap: the browser's errors are left untouched. */
const outcomes = new WeakMap<object, PasskeyOutcome>();

/** How the ceremony behind `err` went, when it came from this module. */
export function passkeyOutcomeOf(err: unknown): PasskeyOutcome | undefined {
  return typeof err === 'object' && err !== null ? outcomes.get(err) : undefined;
}

function tagged<E>(err: E, outcome: PasskeyOutcome): E {
  if (typeof err === 'object' && err !== null) outcomes.set(err, outcome);
  return err;
}

function stopError(reason: StopReason): Error {
  if (reason === 'timeout') {
    return Object.assign(new Error('Passkey sign-in timed out — try again.'), { name: 'TimeoutError' });
  }
  return Object.assign(
    new Error(reason === 'user' ? 'The passkey request was cancelled' : 'The passkey request was replaced by another one'),
    { name: 'AbortError' },
  );
}

const stopOutcome: Record<StopReason, PasskeyOutcome> = {
  user: 'cancelled_by_user',
  superseded: 'aborted_superseded',
  timeout: 'timed_out',
};

/** The error a ceremony throws when it was superseded before it asked the browser (nothing to report). */
function stoodDown(): Error {
  return tagged(stopError(lastStop), stopOutcome[lastStop]);
}

/** Resolve once `p` has settled (either way) — `false` — or after `SETTLE_CAP_MS` — `true`. */
function settled(p: Promise<unknown> | null): Promise<boolean> {
  if (!p) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), SETTLE_CAP_MS);
    void p.then(() => undefined, () => undefined).then(() => { clearTimeout(timer); resolve(false); });
  });
}

/** End whatever is in flight, resolving once it has unwound (`true` if the cap cut the wait short). */
function endInFlight(reason: StopReason): Promise<boolean> {
  generation += 1;
  lastStop = reason;
  active?.stop(reason);
  WebAuthnAbortService.cancelCeremony();
  return settled(inFlight);
}

/**
 * Cancel whatever ceremony is in flight, resolving once it has actually ended.
 *
 * Its caller stops waiting at once; the browser request is aborted, and the
 * returned promise resolves when that has landed (or after the settle cap).
 * Callers that start a request next must await it. `byUser` is the explicit
 * Cancel button: the ceremony then ends as `cancelled_by_user`, which is
 * silent, rather than as superseded.
 */
export function cancelPasskeyCeremony(opts: { byUser?: boolean } = {}): Promise<void> {
  return endInFlight(opts.byUser ? 'user' : 'superseded').then(() => undefined);
}

/**
 * Make way for a new request: supersede anything in flight (or merely fetching)
 * and wait for it to unwind. `mine` is the new ceremony's generation; `ready`
 * resolves to whether the settle cap was hit.
 */
function makeWay(): { mine: number; ready: Promise<boolean> } {
  if (!inFlight) {
    generation += 1;
    lastStop = 'superseded';
    return { mine: generation, ready: Promise.resolve(false) };
  }
  const ready = endInFlight('superseded');
  return { mine: generation, ready };
}

/**
 * Ask the browser, as THE outstanding request, and classify how it went.
 *
 * Reports `started`, then on failure the outcome. The caller's wait can be
 * ended from this side — Cancel, a newer ceremony, or the watchdog at
 * `deadlineMs` — without waiting for the browser to unwind; the request itself
 * stays tracked until it settles, so the next one still waits for it.
 */
async function run<T>(mode: PasskeyMode, start: () => Promise<T>, deadlineMs?: number): Promise<T> {
  reportPasskeyOutcome(mode, 'started');
  const startedAt = Date.now();
  let request: Promise<T>;
  try {
    request = start();
  } catch (err) {
    request = Promise.reject(err);
  }
  inFlight = request;
  const clear = () => { if (inFlight === request) inFlight = null; };
  void request.then(clear, clear);

  let stopReason: StopReason | null = null;
  let stop!: (reason: StopReason) => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = (reason) => {
      if (stopReason) return;
      stopReason = reason;
      reject(stopError(reason));
    };
  });
  stopped.catch(() => undefined);
  const me = { stop };
  active = me;
  const watchdog = deadlineMs === undefined ? null : setTimeout(() => {
    stop('timeout');
    WebAuthnAbortService.cancelCeremony();
  }, deadlineMs);

  try {
    return await Promise.race([request, stopped]);
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    const outcome: PasskeyOutcome = stopReason
      ? stopOutcome[stopReason]
      : name === 'NotAllowedError' || name === 'AbortError'
        ? (Date.now() - startedAt < FAST_FAILURE_MS ? 'not_allowed_fast' : 'not_allowed')
        : 'error';
    reportPasskeyOutcome(mode, outcome);
    throw tagged(err, outcome);
  } finally {
    if (watchdog !== null) clearTimeout(watchdog);
    if (active === me) active = null;
  }
}

/** One ceremony from the top: make way, then {@link run}. Asks the browser synchronously when nothing is in flight. */
function begin<T>(mode: PasskeyMode, start: () => Promise<T>): Promise<T> {
  if (!inFlight) {
    // Nothing to wait for — and enrolment must stay inside the click that
    // started it, so no await may come before the browser call.
    generation += 1;
    lastStop = 'superseded';
    return run(mode, start);
  }
  const { mine, ready } = makeWay();
  return ready.then((capped) => {
    if (mine !== generation) throw stoodDown();
    if (capped) reportPasskeyOutcome(mode, 'settle_cap');
    return run(mode, start);
  });
}

/** The server half: report `succeeded` once it confirms, `error` if it refuses. */
async function confirm<T>(mode: PasskeyMode, call: () => Promise<T>): Promise<T> {
  try {
    const result = await call();
    reportPasskeyOutcome(mode, 'succeeded');
    return result;
  } catch (err) {
    reportPasskeyOutcome(mode, 'error');
    throw err;
  }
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
  const response = await begin('register', () => startRegistration({ optionsJSON: pending.options }));

  const verified = await confirm('register', async () => {
    const res = await api.verifyPasskeyRegistration({ ceremonyId: pending.ceremonyId, response, name });
    if (!res.data?.passkey) throw new Error(res.message || 'Could not register the passkey');
    return res.data;
  });
  // The account's recovery codes ride along — once — when this passkey is its
  // FIRST second factor.
  return { passkey: verified.passkey, ...(verified.recoveryCodes?.length ? { recoveryCodes: verified.recoveryCodes } : {}) };
}

/** Earn a step-up token with a passkey. Same token the password path issues. */
export async function stepUpWithPasskey(): Promise<string> {
  const optionsRes = await api.getPasskeyStepUpOptions();
  const pending = optionsRes.data;
  if (!pending) throw new Error(optionsRes.message || 'Could not start passkey confirmation');

  const response = await begin('stepup', () => startAuthentication({ optionsJSON: pending.options }));

  return confirm('stepup', async () => {
    const verified = await api.verifyPasskeyStepUp({ ceremonyId: pending.ceremonyId, response });
    if (!verified.data?.stepUpToken) throw new Error(verified.message || 'Could not confirm with that passkey');
    return verified.data.stepUpToken;
  });
}

/** A sign-in challenge and when it was issued. */
interface LoginChallenge {
  ceremonyId: string;
  options: PublicKeyCredentialRequestOptionsJSON;
  fetchedAt: number;
}

/** The button's challenge, fetched before the tap. Single-use: taking it clears it. */
let prefetched: LoginChallenge | null = null;
let prefetching: Promise<void> | null = null;

/** How long the server will accept `c`, from when it was issued. */
function lifetime(c: LoginChallenge): number {
  return c.options.timeout ?? DEFAULT_CHALLENGE_TTL_MS;
}

function fresh(c: LoginChallenge): boolean {
  return Date.now() - c.fetchedAt < lifetime(c) - PREFETCH_SAFETY_MARGIN_MS;
}

async function fetchLoginChallenge(): Promise<LoginChallenge> {
  const optionsRes = await api.getPasskeyLoginOptions('button');
  const pending = optionsRes.data;
  if (!pending) throw new Error(optionsRes.message || 'Passkey sign-in is unavailable');
  return { ...pending, fetchedAt: Date.now() };
}

/** Take the pre-fetched challenge if it is still good for a sign-in; it is never handed out twice. */
function takePrefetched(): LoginChallenge | null {
  const held = prefetched;
  prefetched = null;
  return held && fresh(held) ? held : null;
}

/**
 * A held challenge may have gone stale while the page was away — restored from
 * the back/forward cache, or a background tab brought back. Replace it then,
 * rather than let the next tap find it too old and fetch on the spot. Only a
 * challenge this page already held is replaced: coming back never starts a
 * prefetch of its own.
 */
function refreshStalePrefetch(): void {
  if (!prefetched || fresh(prefetched)) return;
  prefetched = null;
  void prefetchPasskeySignIn();
}

let lifecycleBound = false;
function bindLifecycle(): void {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;
  window.addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) refreshStalePrefetch(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshStalePrefetch();
  });
}

/**
 * Fetch the explicit button's challenge ahead of the tap, so the tap goes
 * straight to the browser (waiting, at most, for the autofill request's
 * teardown — never for the network). The sign-in page calls it when the button
 * is about to be used (hovered, focused, pressed, or on screen once the browser
 * is idle) and again after each attempt; it costs a request only when nothing
 * fresh and unused is held. Never throws: without a challenge the tap simply
 * fetches one.
 */
export function prefetchPasskeySignIn(): Promise<void> {
  bindLifecycle();
  if (prefetching) return prefetching;
  if (prefetched && fresh(prefetched)) return Promise.resolve();
  prefetched = null;
  const request = fetchLoginChallenge().then(
    (c) => { prefetched = c; },
    () => undefined,
  ).finally(() => { if (prefetching === request) prefetching = null; });
  prefetching = request;
  return request;
}

/** The button's challenge at tap time: the pre-fetched one, the one still being pre-fetched, or a new one. */
async function buttonChallenge(): Promise<LoginChallenge> {
  const held = takePrefetched();
  if (held) return held;
  if (prefetching) {
    await prefetching;
    const arrived = takePrefetched();
    if (arrived) return arrived;
  }
  return fetchLoginChallenge();
}

async function autofillSignIn(): Promise<void> {
  // Waits silently in the dropdown; anything started meanwhile replaces it.
  const mine = ++generation;
  const optionsRes = await api.getPasskeyLoginOptions('autofill');
  const pending = optionsRes.data;
  if (!pending) throw new Error(optionsRes.message || 'Passkey sign-in is unavailable');
  // Superseded while fetching (the button was pressed, or the page cancelled):
  // starting now would abort the request that replaced this one.
  if (mine !== generation) throw stoodDown();
  // A re-arm follows an attempt whose request may still be unwinding.
  if (inFlight) {
    const capped = await settled(inFlight);
    if (mine !== generation) throw stoodDown();
    if (capped) reportPasskeyOutcome('autofill', 'settle_cap');
  }

  const response = await run('autofill', () => startAuthentication({ optionsJSON: pending.options, useBrowserAutofill: true }));
  await confirm('autofill', async () => {
    const result = await api.completePasskeyLogin({ ceremonyId: pending.ceremonyId, response });
    if (!result.success) throw new Error(result.message || 'Passkey sign-in failed');
  });
}

async function buttonSignIn(): Promise<void> {
  // The button replaces any waiting autofill request: abort it and get the
  // challenge together, then start only once that request has ended.
  const { mine, ready } = makeWay();
  const [challenge, capped] = await Promise.all([buttonChallenge(), ready]);
  if (mine !== generation) throw stoodDown();
  if (capped) reportPasskeyOutcome('button', 'settle_cap');

  // Our own watchdog: a browser that never answers (no sheet, no error) must
  // not leave the page waiting forever. The challenge dies `lifetime` after it
  // was issued, so the wait is what is left of that, plus a grace.
  const remaining = Math.max(0, lifetime(challenge) - (Date.now() - challenge.fetchedAt));
  const response = await run(
    'button',
    () => startAuthentication({ optionsJSON: challenge.options, useBrowserAutofill: false }),
    remaining + WATCHDOG_GRACE_MS,
  );
  await confirm('button', async () => {
    const result = await api.completePasskeyLogin({ ceremonyId: challenge.ceremonyId, response });
    if (!result.success) throw new Error(result.message || 'Passkey sign-in failed');
  });
}

/**
 * Sign in with a passkey, either from the explicit button or from the browser's
 * autofill dropdown (`autofill: true` — "conditional UI", which waits silently
 * until the person picks a credential instead of opening a modal).
 *
 * Resolves once the session is established (the API client has applied the
 * tokens); the caller refreshes the profile and navigates.
 */
export function signInWithPasskey(opts: { autofill?: boolean } = {}): Promise<void> {
  return opts.autofill === true ? autofillSignIn() : buttonSignIn();
}

/** Test seam: forget all module state. */
export function __resetPasskeysForTests(): void {
  inFlight = null;
  active = null;
  generation = 0;
  lastStop = 'superseded';
  prefetched = null;
  prefetching = null;
}
