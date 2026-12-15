// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { MfaRequiredError, continueAfterStepUp } from '@/lib/api/errors';

/**
 * For a toolchain write's `catch`: `true` when the dashboard shell owns `err`,
 * so the panel must not report it as its own failure —
 *  - a step-up refusal the global dialog took over (the token raced its
 *    expiry): `onResumed` runs with the replay's result once it lands, so the
 *    panel can say what happened and refresh what changed;
 *  - a session refusal (`MFA_REQUIRED` / `REAUTH_REQUIRED`), which the shell's
 *    own dialog explains.
 */
export function shellOwnsRefusal<T = unknown>(err: unknown, onResumed: (result: T) => void): boolean {
  return continueAfterStepUp<T>(err, onResumed) || err instanceof MfaRequiredError;
}
