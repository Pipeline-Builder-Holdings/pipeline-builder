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
 * NOTHING WAITS FOREVER, NOTHING OUTLIVES ITS CHALLENGE. Each browser request
 * is told what is left of its challenge's life, a modal one has a watchdog of
 * our own past that, and the autofill request — which waits indefinitely — is
 * re-armed on a new challenge before its old one expires.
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
/**
 * A challenge is handed to the browser only while at least this much of its
 * life remains (capped at half its lifetime, for a deployment that runs short
 * ones): a pre-fetched one older than that is replaced, a waiting autofill
 * request is re-armed on a new one, and an enrolment refuses to start.
 */
export const CHALLENGE_SAFETY_MARGIN_MS = 30_000;
/** A modal request's watchdog fires this long after its challenge expires — past the browser's own timeout. */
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
let inFlight: { request: Promise<unknown>; mode: PasskeyMode } | null = null;
/** The caller-side wait for that request: stopping it ends the wait at once. */
let active: { stop: (reason: StopReason) => void } | null = null;
/**
 * Moves every time a ceremony is started or cancelled. A ceremony that finds it
 * moved while it was fetching or waiting has been superseded, and stands down.
 */
let generation = 0;
/** Which ceremony started the current generation (`null` once it was cancelled). */
let owner: PasskeyMode | null = null;
/** Why the generation last moved — what a stood-down ceremony reports. */
let lastStop: StopReason = 'superseded';

/** How each thrown ceremony error went. A WeakMap: the browser's errors are left untouched. */
const outcomes = new WeakMap<object, PasskeyOutcome>();

/**
 * How the ceremony behind `err` went, when it came from this module: set once
 * the browser was asked (or the ceremony stood down). A failure to fetch the
 * challenge — before any of that — has none.
 */
export function passkeyOutcomeOf(err: unknown): PasskeyOutcome | undefined {
  return typeof err === 'object' && err !== null ? outcomes.get(err) : undefined;
}

/** Errors from fetching a challenge: the ceremony failed before there was anything to ask the browser. */
const unstarted = new WeakSet<object>();

/**
 * Whether `err` ended a ceremony before it began — its challenge could not be
 * fetched (network, rate limit, a busy server). For a request nobody asked for
 * (the autofill one) that is nothing to tell anyone about.
 */
export function passkeyNeverStarted(err: unknown): boolean {
  return typeof err === 'object' && err !== null && unstarted.has(err);
}

function tagged<E>(err: E, outcome: PasskeyOutcome): E {
  if (typeof err === 'object' && err !== null) outcomes.set(err, outcome);
  return err;
}

function stopError(reason: StopReason): Error {
  if (reason === 'timeout') {
    return Object.assign(new Error('The passkey request timed out — try again.'), { name: 'TimeoutError' });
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

/** Thrown by {@link finishPasskeyRegistration} when the challenge is too close to expiry to start on. */
class ChallengeExpiredError extends Error {
  override name = 'ChallengeExpiredError';
}

/** Whether `err` is an enrolment refused because its challenge had (nearly) expired — start again. */
export function isPasskeyChallengeExpired(err: unknown): boolean {
  return err instanceof ChallengeExpiredError;
}

/** A challenge from the server, and when it arrived. */
interface Challenge<O extends { timeout?: number }> {
  ceremonyId: string;
  options: O;
  fetchedAt: number;
}

/** How long the server will accept `c`, from when it was issued. */
function lifetime(c: Challenge<{ timeout?: number }>): number {
  return c.options.timeout ?? DEFAULT_CHALLENGE_TTL_MS;
}

/** What is left of `c`'s life now. */
function remaining(c: Challenge<{ timeout?: number }>): number {
  return Math.max(0, lifetime(c) - (Date.now() - c.fetchedAt));
}

function safetyMargin(c: Challenge<{ timeout?: number }>): number {
  return Math.min(CHALLENGE_SAFETY_MARGIN_MS, lifetime(c) / 2);
}

/** Whether enough of `c`'s life remains to hand it to the browser. */
function usable(c: Challenge<{ timeout?: number }>): boolean {
  return remaining(c) > safetyMargin(c);
}

/**
 * `c`'s options as the browser gets them: its timeout is what is LEFT of the
 * challenge, so the browser gives up when the server would — never creating a
 * passkey, or signing a challenge, the server will refuse.
 */
function forBrowser<O extends { timeout?: number }>(c: Challenge<O>): O {
  return { ...c.options, timeout: remaining(c) };
}

/** Wakes an autofill re-arm parked until the page is visible ({@link untilVisible}). */
let wakeParked: (() => void) | null = null;

/** Make `mode` the current ceremony: anything still fetching (or parked) for an older one stands down. */
function claim(mode: PasskeyMode): number {
  generation += 1;
  lastStop = 'superseded';
  owner = mode;
  wakeParked?.();
  return generation;
}

/**
 * Resolve once the page is visible — or once anything claims the page or
 * cancels, so a parked re-arm stands down at once instead of waiting for a tab
 * that may never be shown again.
 */
function untilVisible(): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return Promise.resolve();
  return new Promise((resolve) => {
    const onChange = () => { if (document.visibilityState !== 'hidden') done(); };
    const done = () => {
      document.removeEventListener('visibilitychange', onChange);
      if (wakeParked === done) wakeParked = null;
      resolve();
    };
    document.addEventListener('visibilitychange', onChange);
    wakeParked = done;
  });
}

/** Resolve once `p` has settled (either way) — `false` — or after `SETTLE_CAP_MS` — `true`. */
function settled(p: Promise<unknown> | undefined): Promise<boolean> {
  if (!p) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), SETTLE_CAP_MS);
    void p.then(() => undefined, () => undefined).then(() => { clearTimeout(timer); resolve(false); });
  });
}

/** Abort the outstanding request, resolving once it has unwound (`true` if the cap cut the wait short). */
function stopInFlight(reason: StopReason): Promise<boolean> {
  active?.stop(reason);
  WebAuthnAbortService.cancelCeremony();
  return settled(inFlight?.request);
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
  const reason: StopReason = opts.byUser ? 'user' : 'superseded';
  generation += 1;
  lastStop = reason;
  owner = null;
  wakeParked?.();
  return stopInFlight(reason).then(() => undefined);
}

/**
 * Cancel the autofill request — and only that: when the current ceremony is
 * anything else (the button, a step-up), this touches nothing. For the
 * sign-in page turning autofill off while one is armed.
 */
export function cancelPasskeyAutofill(): Promise<void> {
  return owner === 'autofill' ? cancelPasskeyCeremony() : Promise.resolve();
}

/** How {@link run} may end the wait from this side, besides Cancel and a newer ceremony. */
interface RunLimits {
  /**
   * The timeout handed to the browser. A watchdog ends the wait a grace after
   * it (a browser that never answers must not leave the page waiting forever),
   * and a NotAllowedError arriving once it has run out is `timed_out`.
   */
  timeoutMs?: number;
  /**
   * End the request after this long — the autofill request, which waits
   * indefinitely, before its challenge expires. The caller sees an
   * `aborted_superseded` ending it caused itself, and arms a new one.
   */
  refreshInMs?: number;
}

/**
 * Ask the browser, as THE outstanding request, and classify how it went.
 *
 * Reports `started`, then on failure the outcome. The caller's wait can be
 * ended from this side — Cancel, a newer ceremony, the watchdog or the refresh
 * ({@link RunLimits}) — without waiting for the browser to unwind; the request
 * itself stays tracked until it settles, so the next one still waits for it.
 */
async function run<T>(mode: PasskeyMode, start: () => Promise<T>, limits: RunLimits = {}): Promise<T> {
  reportPasskeyOutcome(mode, 'started');
  const startedAt = Date.now();
  let request: Promise<T>;
  try {
    request = start();
  } catch (err) {
    request = Promise.reject(err);
  }
  const entry = { request, mode };
  inFlight = entry;
  const clear = () => { if (inFlight === entry) inFlight = null; };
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
  const end = (reason: StopReason) => {
    stop(reason);
    WebAuthnAbortService.cancelCeremony();
  };

  const { timeoutMs, refreshInMs } = limits;
  const watchdog = timeoutMs === undefined ? null : setTimeout(() => end('timeout'), timeoutMs + WATCHDOG_GRACE_MS);
  const refresh = refreshInMs === undefined ? null : setTimeout(() => end('superseded'), refreshInMs);

  try {
    return await Promise.race([request, stopped]);
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    const elapsed = Date.now() - startedAt;
    const outcome: PasskeyOutcome = stopReason
      ? stopOutcome[stopReason]
      : name === 'NotAllowedError' || name === 'AbortError'
        ? (timeoutMs !== undefined && elapsed >= timeoutMs ? 'timed_out'
          : elapsed < FAST_FAILURE_MS ? 'not_allowed_fast' : 'not_allowed')
        : 'error';
    reportPasskeyOutcome(mode, outcome);
    throw tagged(err, outcome);
  } finally {
    if (watchdog !== null) clearTimeout(watchdog);
    if (refresh !== null) clearTimeout(refresh);
    if (active === me) active = null;
  }
}

/**
 * Hand-off for a modal ceremony claimed as `mine`: replace whatever is in
 * flight and wait for it to unwind, then {@link run}. Asks the browser
 * synchronously when nothing is in flight — enrolment must stay inside the
 * click that started it, so no await may come before the browser call.
 */
function begin<T>(mode: PasskeyMode, mine: number, start: () => Promise<T>, timeoutMs: number): Promise<T> {
  if (mine !== generation) return Promise.reject(stoodDown());
  if (!inFlight) return run(mode, start, { timeoutMs });
  return stopInFlight('superseded').then((capped) => {
    if (mine !== generation) throw stoodDown();
    if (capped) reportPasskeyOutcome(mode, 'settle_cap');
    return run(mode, start, { timeoutMs });
  });
}

/** The server half: report `succeeded` once it confirms, `error` (tagged too) if it refuses. */
async function confirm<T>(mode: PasskeyMode, call: () => Promise<T>): Promise<T> {
  try {
    const result = await call();
    reportPasskeyOutcome(mode, 'succeeded');
    return result;
  } catch (err) {
    reportPasskeyOutcome(mode, 'error');
    throw tagged(err, 'error');
  }
}

/** A registration challenge, fetched and waiting for the browser ceremony. */
export type PendingPasskeyRegistration = Challenge<PublicKeyCredentialCreationOptionsJSON>;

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
  return { ...pending, fetchedAt: Date.now() };
}

/**
 * Enrolment, step 2 — call it from a click handler: the browser ceremony, then
 * storing the new credential. Refused ({@link isPasskeyChallengeExpired}) when
 * the challenge from step 1 is too close to expiry: the browser would create a
 * passkey on the device that the server then refuses to record.
 */
export async function finishPasskeyRegistration(
  pending: PendingPasskeyRegistration,
  name: string,
): Promise<{ passkey: Passkey; recoveryCodes?: string[] }> {
  if (!usable(pending)) {
    throw new ChallengeExpiredError('This confirmation expired before the passkey was created. Press “Add passkey” to start again.');
  }
  const response = await begin(
    'register',
    claim('register'),
    () => startRegistration({ optionsJSON: forBrowser(pending) }),
    remaining(pending),
  );

  const verified = await confirm('register', async () => {
    const res = await api.verifyPasskeyRegistration({ ceremonyId: pending.ceremonyId, response, name });
    if (!res.data?.passkey) throw new Error(res.message || 'Could not register the passkey');
    return res.data;
  });
  // The account's recovery codes ride along — once — when this passkey is its
  // FIRST second factor.
  return { passkey: verified.passkey, ...(verified.recoveryCodes?.length ? { recoveryCodes: verified.recoveryCodes } : {}) };
}

/**
 * Earn a step-up token with a passkey. Same token the password path issues.
 * Claimed before its challenge is fetched, so a dialog closed (or a page left)
 * during that fetch never opens a sheet afterwards.
 */
export async function stepUpWithPasskey(): Promise<string> {
  const mine = claim('stepup');
  const optionsRes = await api.getPasskeyStepUpOptions();
  if (!optionsRes.data) throw new Error(optionsRes.message || 'Could not start passkey confirmation');
  const challenge = { ...optionsRes.data, fetchedAt: Date.now() };

  const response = await begin(
    'stepup',
    mine,
    () => startAuthentication({ optionsJSON: forBrowser(challenge) }),
    remaining(challenge),
  );

  return confirm('stepup', async () => {
    const verified = await api.verifyPasskeyStepUp({ ceremonyId: challenge.ceremonyId, response });
    if (!verified.data?.stepUpToken) throw new Error(verified.message || 'Could not confirm with that passkey');
    return verified.data.stepUpToken;
  });
}

type LoginChallenge = Challenge<PublicKeyCredentialRequestOptionsJSON>;

/** The button's challenge, fetched before the tap. Single-use: taking it clears it. */
let prefetched: LoginChallenge | null = null;
let prefetching: Promise<void> | null = null;

async function fetchLoginChallenge(mode: 'autofill' | 'button'): Promise<LoginChallenge> {
  try {
    const optionsRes = await api.getPasskeyLoginOptions(mode);
    const pending = optionsRes.data;
    if (!pending) throw new Error(optionsRes.message || 'Passkey sign-in is unavailable');
    return { ...pending, fetchedAt: Date.now() };
  } catch (err) {
    if (typeof err === 'object' && err !== null) unstarted.add(err);
    throw err;
  }
}

/** Take the pre-fetched challenge if it is still good for a sign-in; it is never handed out twice. */
function takePrefetched(): LoginChallenge | null {
  const held = prefetched;
  prefetched = null;
  return held && usable(held) ? held : null;
}

/**
 * A held challenge may have gone stale while the page was away — restored from
 * the back/forward cache, or a background tab brought back. Replace it then,
 * rather than let the next tap find it too old and fetch on the spot. Only a
 * challenge this page already held is replaced: coming back never starts a
 * prefetch of its own.
 */
function refreshStalePrefetch(): void {
  if (!prefetched || usable(prefetched)) return;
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
 * is idle); it costs a request only when nothing usable and unused is held.
 * Never throws: without a challenge the tap simply fetches one.
 */
export function prefetchPasskeySignIn(): Promise<void> {
  bindLifecycle();
  if (prefetching) return prefetching;
  if (prefetched && usable(prefetched)) return Promise.resolve();
  prefetched = null;
  const request = fetchLoginChallenge('button').then(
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
  return fetchLoginChallenge('button');
}

/**
 * The autofill request: waits silently in the dropdown for as long as the page
 * is open, re-armed on a new challenge before each one expires (a pick on an
 * expired one would be refused) — or, in a hidden tab, ended then and re-armed
 * once the tab is shown. Anything started meanwhile replaces it.
 */
async function autofillSignIn(): Promise<void> {
  const mine = claim('autofill');
  for (let rearm = false; ; rearm = true) {
    if (rearm) {
      await untilVisible();
      if (mine !== generation) throw stoodDown();
    }
    const challenge = await fetchLoginChallenge('autofill');
    // Superseded while fetching (the button was pressed, or the page cancelled):
    // starting now would abort the request that replaced this one.
    if (mine !== generation) throw stoodDown();
    // An older autofill request still waiting is replaced; any other request
    // (an attempt that just ended) is left to unwind.
    if (inFlight) {
      const capped = await (inFlight.mode === 'autofill' ? stopInFlight('superseded') : settled(inFlight.request));
      if (mine !== generation) throw stoodDown();
      if (capped) reportPasskeyOutcome('autofill', 'settle_cap');
    }

    let response: Awaited<ReturnType<typeof startAuthentication>>;
    try {
      response = await run(
        'autofill',
        () => startAuthentication({ optionsJSON: forBrowser(challenge), useBrowserAutofill: true }),
        { refreshInMs: remaining(challenge) - safetyMargin(challenge) },
      );
    } catch (err) {
      // Replaced by its own refresh (nothing newer claimed the page): go again.
      if (mine === generation && passkeyOutcomeOf(err) === 'aborted_superseded') continue;
      throw err;
    }
    await confirm('autofill', async () => {
      const result = await api.completePasskeyLogin({ ceremonyId: challenge.ceremonyId, response });
      if (!result.success) throw new Error(result.message || 'Passkey sign-in failed');
    });
    return;
  }
}

async function buttonSignIn(): Promise<void> {
  // The button replaces any waiting autofill request: abort it and get the
  // challenge together, then start only once that request has ended.
  const mine = claim('button');
  const ready = inFlight ? stopInFlight('superseded') : Promise.resolve(false);
  const [challenge, capped] = await Promise.all([buttonChallenge(), ready]);
  if (mine !== generation) throw stoodDown();
  if (capped) reportPasskeyOutcome('button', 'settle_cap');

  const response = await run(
    'button',
    () => startAuthentication({ optionsJSON: forBrowser(challenge), useBrowserAutofill: false }),
    { timeoutMs: remaining(challenge) },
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
  owner = null;
  lastStop = 'superseded';
  prefetched = null;
  prefetching = null;
  wakeParked = null;
}
