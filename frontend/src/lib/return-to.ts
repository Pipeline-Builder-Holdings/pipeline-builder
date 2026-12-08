// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Return-to after sign-in.
 *
 * ONE mechanism for every "sign in, then take me back" path: a same-origin path
 * held in tab-scoped `sessionStorage['pb.postSignIn']`. Written when a session
 * expires, when the auth guard bounces a signed-out visitor, and by the device
 * approval page; read by every sign-in completion (password, MFA, passkey,
 * OAuth via its intent's `returnUrl`, SSO callback, and the landing page's own
 * "already signed in" redirect).
 *
 * Everything that crosses this boundary goes through {@link sanitizeReturnPath}
 * — on write AND on read, because sessionStorage and an OAuth intent are both
 * attacker-reachable inputs from the page's point of view.
 */

import { sameOriginPath } from './same-origin';

export const POST_SIGN_IN_KEY = 'pb.postSignIn';
export const DEFAULT_POST_SIGN_IN_PATH = '/dashboard';

/** `/auth/*` pages that are real destinations (not sign-in machinery). */
const AUTH_DESTINATIONS = new Set(['/auth/device']);

/**
 * Accept only a same-origin, in-app path ({@link sameOriginPath}) that is a
 * real destination; anything else is `null`.
 *
 * On top of the same-origin rules this refuses the landing page itself, the
 * `/login` forwarder to it (which would hand a signed-in visitor back to `/`,
 * and `/` back to it), and `/auth/*` sign-in machinery (callbacks, register,
 * verify-email) — returning into those loops.
 */
export function sanitizeReturnPath(raw: unknown): string | null {
  const path = sameOriginPath(raw);
  if (!path) return null;
  const pathname = new URL(path, 'http://return-to.invalid').pathname;
  if (pathname === '/' || pathname === '/login' || pathname === '/login/') return null;
  if ((pathname === '/auth' || pathname.startsWith('/auth/')) && !AUTH_DESTINATIONS.has(pathname)) return null;
  return path;
}

// A sign-in completes on two racing paths — the sign-in call's own navigation
// and the landing page's "you are signed in now" effect. Whichever reads first
// consumes the stored value; the other must reach the SAME answer, so the
// claimed path is kept briefly in memory.
const CLAIM_TTL_MS = 10_000;
let claimed: { path: string; at: number } | null = null;

function readStored(): string | null {
  try {
    return sanitizeReturnPath(window.sessionStorage.getItem(POST_SIGN_IN_KEY));
  } catch {
    return null;
  }
}

/** Remember where to return after the next sign-in. Unsafe paths are ignored. */
export function rememberReturnPath(path: string): void {
  claimed = null;
  const safe = sanitizeReturnPath(path);
  try {
    if (safe) window.sessionStorage.setItem(POST_SIGN_IN_KEY, safe);
    else window.sessionStorage.removeItem(POST_SIGN_IN_KEY);
  } catch {
    // Storage unavailable (privacy mode): the user just lands on the dashboard.
  }
}

/** The remembered path without consuming it (e.g. to hand to an OAuth intent). */
export function peekReturnPath(): string | null {
  return readStored();
}

/** Drop any remembered path (sign-out: the next person starts fresh). */
export function forgetReturnPath(): void {
  claimed = null;
  try {
    window.sessionStorage.removeItem(POST_SIGN_IN_KEY);
  } catch {
    /* nothing to forget */
  }
}

/**
 * Where a just-completed sign-in should land: an explicit candidate (an OAuth
 * intent's `returnUrl`) if it is safe, else the remembered path, else the
 * dashboard. Consumes the remembered path.
 */
export function takeReturnPath(candidate?: string | null): string {
  const explicit = sanitizeReturnPath(candidate);
  const stored = readStored();
  try {
    window.sessionStorage.removeItem(POST_SIGN_IN_KEY);
  } catch {
    /* ignore */
  }
  const now = Date.now();
  if (stored) claimed = { path: stored, at: now };
  if (explicit) return explicit;
  if (claimed && now - claimed.at <= CLAIM_TTL_MS) return claimed.path;
  claimed = null;
  return DEFAULT_POST_SIGN_IN_PATH;
}
