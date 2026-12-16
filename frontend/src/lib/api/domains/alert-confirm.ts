// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ANONYMOUS half of email alert destinations: confirming the address from
 * the emailed link. Sends no identity (see `../anonymous`); the address's owner
 * may have no account.
 */
import { anonymousRequest } from '../anonymous';

/**
 * Confirm an email alert destination with the single-use token from the
 * confirmation email (24 hours). Called only from an explicit button press —
 * never on page load, so a mail scanner that opens the link cannot confirm it.
 */
export function confirmAlertDestinationEmail(token: string, opts: { signal?: AbortSignal } = {}): Promise<unknown> {
  return anonymousRequest<unknown>('/api/observability/alert-destinations/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
    signal: opts.signal,
  });
}
