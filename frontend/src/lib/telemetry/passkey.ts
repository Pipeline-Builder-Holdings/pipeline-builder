// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Passkey ceremony outcomes that only the browser sees — a prompt that never
 * opened, a sheet the person dismissed, the page's own watchdog — batched to
 * ops-center's `POST /api/observability/client-vitals/passkey` and counted on
 * `client_passkey_ceremonies_total{mode,outcome,browser}` (Prometheus; the
 * `PasskeySignInsFailing` alert reads it).
 *
 * ANONYMOUS by design: the sign-in that most needs counting is the one that
 * never produced a session, so these are sent with no bearer and no cookie
 * (`credentials: 'omit'`) — signed in or not — and carry nothing but three
 * closed-set labels. The browser label is a coarse ENGINE family derived here;
 * the user agent itself never leaves the page.
 *
 * Fire-and-forget: batched briefly so one attempt is one request, flushed when
 * the page is hidden, and nothing here ever throws or blocks a sign-in.
 */

import { sendPasskeyOutcomes } from '../api/domains/passkey-telemetry';
import { API_URL } from '../api/util';

/** Which ceremony: the sign-in page's autofill (conditional UI) or button, a step-up, an enrolment. */
export type PasskeyMode = 'autofill' | 'button' | 'stepup' | 'register';

/**
 * How it went (lib/passkeys.ts classifies). `started` once per browser
 * request, then one terminal outcome; `settle_cap` is an extra mark on a
 * request that started before the one it replaced had finished unwinding.
 */
export type PasskeyOutcome =
  | 'started'
  | 'succeeded'
  | 'cancelled_by_user'
  | 'not_allowed_fast'
  | 'not_allowed'
  | 'timed_out'
  | 'settle_cap'
  | 'aborted_superseded'
  | 'error';

export type BrowserFamily = 'safari' | 'chrome' | 'firefox' | 'other';

/** Where the samples go (same origin; nginx proxies `/api/observability` to ops-center) — sent by `sendPasskeyOutcomes` (lib/api/domains/passkey-telemetry.ts). */
export const PASSKEY_TELEMETRY_PATH = `${API_URL}/api/observability/client-vitals/passkey`;

/** Samples per request — the server's cap. */
const MAX_BATCH = 20;
/** How long a sample waits for company: one attempt's `started` and outcome usually share a request. */
const FLUSH_DELAY_MS = 1_000;

interface PasskeySample { kind: 'passkey'; mode: PasskeyMode; outcome: PasskeyOutcome; browser: BrowserFamily }

let queue: PasskeySample[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let lifecycleBound = false;
let family: BrowserFamily | null = null;

/**
 * The browser ENGINE, coarsely — which is what decides how a passkey ceremony
 * behaves. Every iOS/iPadOS browser is WebKit whatever its brand (CriOS, FxiOS,
 * EdgiOS), so all of them are `safari`; Chromium brands (Edge, Opera, Samsung)
 * are `chrome`; Gecko is `firefox`.
 */
export function browserFamily(ua: string): BrowserFamily {
  if (/\b(iPhone|iPad|iPod)\b/.test(ua)) return 'safari';
  if (/\bFirefox\//.test(ua)) return 'firefox';
  if (/\b(Chrome|Chromium|CriOS|Edg|OPR|SamsungBrowser)\//.test(ua)) return 'chrome';
  if (/\bVersion\/[\d.]+.*\bSafari\//.test(ua)) return 'safari';
  return 'other';
}

function currentFamily(): BrowserFamily {
  if (family === null) family = browserFamily(typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '');
  return family;
}

function bindLifecycle(): void {
  if (lifecycleBound || typeof document === 'undefined') return;
  lifecycleBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPasskeyTelemetry();
  });
  // Safari does not always fire visibilitychange on unload; pagehide covers it.
  window.addEventListener('pagehide', () => flushPasskeyTelemetry());
}

/** Send whatever is queued, now. Never throws; a batch that could not go is dropped. */
export function flushPasskeyTelemetry(): void {
  if (timer !== null) { clearTimeout(timer); timer = null; }
  if (queue.length === 0) return;
  const samples = queue;
  queue = [];
  sendPasskeyOutcomes(samples);
}

/** Count one ceremony outcome. Never throws. */
export function reportPasskeyOutcome(mode: PasskeyMode, outcome: PasskeyOutcome): void {
  try {
    bindLifecycle();
    queue.push({ kind: 'passkey', mode, outcome, browser: currentFamily() });
    if (queue.length >= MAX_BATCH) { flushPasskeyTelemetry(); return; }
    if (timer === null) timer = setTimeout(flushPasskeyTelemetry, FLUSH_DELAY_MS);
  } catch {
    // Reporting must never break the ceremony it describes.
  }
}

/** Test seam: forget all module state. */
export function __resetPasskeyTelemetryForTests(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  queue = [];
  family = null;
}
