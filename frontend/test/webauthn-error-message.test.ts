// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * src/lib/webauthn.ts — what a failed WebAuthn ceremony says.
 *
 * A dismissed or timed-out prompt (NotAllowedError / AbortError) stays silent.
 * The exception is a security key with NO PIN: the platform requires user
 * verification, a PIN-less key cannot give it, and a sign-in that fails for
 * that reason must say how to fix it — but only where the browser gives a
 * distinguishable signal (a ConstraintError on a sign-in, or a NotAllowedError
 * whose message names user verification or a PIN). A bare NotAllowedError
 * proves nothing, so it is not guessed at.
 */
import { describe, it, expect } from '@jest/globals';
import { SECURITY_KEY_PIN_MESSAGE, needsSecurityKeyPin, webauthnErrorMessage } from '../src/lib/webauthn';

const err = (name: string, message = 'x', cause?: unknown) => Object.assign(new Error(message), { name, ...(cause ? { cause } : {}) });

describe('security keys without a PIN', () => {
  it('reads a NotAllowedError that names user verification or a PIN as a missing PIN', () => {
    const uv = err('NotAllowedError', 'The authenticator does not support user verification.');
    const pin = err('NotAllowedError', 'This security key needs a PIN, but none is set');
    expect(needsSecurityKeyPin(uv)).toBe(true);
    expect(needsSecurityKeyPin(pin)).toBe(true);
    expect(webauthnErrorMessage(uv)).toBe(SECURITY_KEY_PIN_MESSAGE);
    expect(webauthnErrorMessage(pin)).toBe(SECURITY_KEY_PIN_MESSAGE);
  });

  it('looks through the library wrapper to the browser error it carries', () => {
    const wrapped = err('NotAllowedError', 'wrapped', err('NotAllowedError', 'User verification is required'));
    expect(needsSecurityKeyPin(wrapped)).toBe(true);
  });

  it('reads a ConstraintError on a SIGN-IN as a missing PIN, but not on an enrolment', () => {
    expect(webauthnErrorMessage(err('ConstraintError'), undefined, 'authenticate')).toBe(SECURITY_KEY_PIN_MESSAGE);
    expect(webauthnErrorMessage(err('ConstraintError'), undefined, 'register'))
      .toBe('This device can\'t create a passkey that meets the security requirements');
  });

  it('does not guess: a plain NotAllowedError is still a silent cancel', () => {
    const plain = err('NotAllowedError', 'The operation either timed out or was not allowed.');
    expect(needsSecurityKeyPin(plain)).toBe(false);
    expect(webauthnErrorMessage(plain)).toBeNull();
    expect(webauthnErrorMessage(err('AbortError'))).toBeNull();
  });

  it('says what to do', () => {
    expect(SECURITY_KEY_PIN_MESSAGE).toBe('This security key needs a PIN set up to sign in.');
  });
});

describe('errors whose meaning depends on the ceremony', () => {
  const named = (name: string) => Object.assign(new Error('x'), { name });

  it('an InvalidStateError on a sign-in or step-up is a request still open, not an already-registered passkey', () => {
    expect(webauthnErrorMessage(named('InvalidStateError'), 'fallback', 'register')).toBe('This passkey is already registered');
    const message = webauthnErrorMessage(named('InvalidStateError'), 'fallback', 'authenticate');
    expect(message).not.toMatch(/already registered/);
    expect(message).toMatch(/try again/i);
  });

  it('a NotSupportedError on a sign-in does not talk about creating a passkey', () => {
    expect(webauthnErrorMessage(named('NotSupportedError'), 'fallback', 'register')).toMatch(/create/);
    expect(webauthnErrorMessage(named('NotSupportedError'), 'fallback', 'authenticate')).not.toMatch(/create/);
  });
});
