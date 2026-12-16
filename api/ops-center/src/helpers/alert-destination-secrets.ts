// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The two secrets an alert destination can carry:
 *
 *  - an `email` destination's single-use CONFIRMATION token. Random, stored as a
 *    sha256 hash with an expiry, and consumed only by an explicit POST from the
 *    confirm page (a mail scanner opening the link cannot confirm it). Until it
 *    is consumed the address receives nothing but the confirmation mail, which
 *    is what keeps the alert mailer from being a relay to arbitrary addresses.
 *  - a `webhook` destination's HMAC SIGNING secret: api-core's
 *    `mintSigningSecret` / `readSigningSecret`, shown to the caller once (at
 *    create and at rotate) and passed to the shared webhook channel as
 *    `target.secret`.
 */

import { mintHashedToken } from '@pipeline-builder/api-core';
import { config } from '../config/index.js';

/** How long an emailed confirmation link works. */
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * A fresh confirmation token, its hash for the row, and when it expires. The
 * confirm endpoint checks a token against api-core's `HASHED_TOKEN_PATTERN` and
 * looks it up by `hashToken`.
 */
export function mintVerifyToken(now: Date = new Date()): { token: string; hash: string; expiresAt: Date } {
  return mintHashedToken(VERIFY_TOKEN_TTL_MS, now);
}

/** The confirm PAGE the email links to; the page POSTs the token on a click. */
export function verifyUrlFor(token: string): string {
  return `${config.app.frontendUrl.replace(/\/+$/, '')}/alerts/confirm?token=${encodeURIComponent(token)}`;
}
