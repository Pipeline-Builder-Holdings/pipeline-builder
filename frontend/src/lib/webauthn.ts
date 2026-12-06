// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Turning WebAuthn's DOMExceptions into something a person can act on.
 *
 * The browser reports every ceremony outcome as a `DOMException`, and the most
 * common one by far — `NotAllowedError` — means "the user dismissed the prompt,
 * or it timed out". That is a CANCEL, not a failure: showing a red banner for it
 * would scold people for closing a dialog they opened by accident. So it maps to
 * `null`, and callers render nothing.
 *
 * The rest carry a specific, non-generic explanation, because the generic
 * message ("The operation either timed out or was not allowed") tells the user
 * nothing they can do something about.
 */

import { formatError } from './constants';

/** The DOM error names a ceremony can realistically end with. */
const MESSAGES: Record<string, string> = {
  // The same authenticator is already enrolled — `excludeCredentials` is what
  // produced this, so it is a duplicate, not a fault.
  InvalidStateError: 'This passkey is already registered',
  // The RP ID doesn't match the page's origin. Almost always a deployment
  // mismatch rather than anything the person did.
  SecurityError: 'Passkeys aren\'t available on this domain. Contact your administrator.',
  // No authenticator could satisfy the request (no platform authenticator, or an
  // algorithm/transport nothing on the device supports).
  NotSupportedError: 'This device can\'t create a passkey',
  ConstraintError: 'This device can\'t create a passkey that meets the security requirements',
};

/** What a sign-in with a PIN-less security key is told (the platform requires user verification). */
export const SECURITY_KEY_PIN_MESSAGE = 'This security key needs a PIN set up to sign in.';

/** User verification or a PIN, named in a browser's error text. */
const NEEDS_UV = /\buser verification\b|\bPIN\b/i;

/**
 * Whether the browser SAID the authenticator could not verify the user — a
 * security key with no PIN set, against the platform's
 * `userVerification: 'required'`. Only an explicit signal counts: a
 * NotAllowedError whose message names user verification or a PIN (looked for
 * on the error and on the browser error the library wraps as its `cause`). A
 * bare NotAllowedError is what a dismissed prompt looks like too, so it is
 * never read as this.
 */
export function needsSecurityKeyPin(err: unknown): boolean {
  const e = err as { name?: string; message?: unknown; cause?: { message?: unknown } } | null;
  if (e?.name !== 'NotAllowedError') return false;
  return [e.message, e.cause?.message].some((m) => typeof m === 'string' && NEEDS_UV.test(m));
}

/**
 * The message to show for a failed ceremony, or `null` when the person simply
 * cancelled (or let it time out) and nothing should be shown.
 *
 * `ceremony` matters for one error: a ConstraintError on a SIGN-IN means the
 * authenticator cannot do the user verification the platform requires (a
 * security key with no PIN), while on an ENROLMENT it is the broader "can't
 * create a passkey that meets the requirements".
 */
export function webauthnErrorMessage(
  err: unknown,
  fallback = 'Passkey request failed',
  ceremony: 'authenticate' | 'register' = 'register',
): string | null {
  const name = (err as { name?: string } | null)?.name;
  if (needsSecurityKeyPin(err)) return SECURITY_KEY_PIN_MESSAGE;
  if (name === 'ConstraintError' && ceremony === 'authenticate') return SECURITY_KEY_PIN_MESSAGE;
  if (name === 'NotAllowedError' || name === 'AbortError') return null;
  if (name && MESSAGES[name]) return MESSAGES[name];
  return formatError(err, fallback);
}
