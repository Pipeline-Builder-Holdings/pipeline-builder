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
 *  - a `webhook` destination's HMAC SIGNING secret. Random, stored encrypted
 *    under the org's key, shown to the caller once (at create and at rotate),
 *    and passed to the shared webhook channel as `target.secret`.
 */

import { createHash, randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret, isEncryptedBlob } from '@pipeline-builder/api-core';
import { config } from '../config/index.js';

/** How long an emailed confirmation link works. */
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/** The shape a confirmation token must have before it is looked up (32 random bytes, base64url). */
export const VERIFY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function hashVerifyToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A fresh confirmation token, its hash for the row, and when it expires. */
export function mintVerifyToken(now: Date = new Date()): { token: string; hash: string; expiresAt: Date } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashVerifyToken(token), expiresAt: new Date(now.getTime() + VERIFY_TOKEN_TTL_MS) };
}

/** The confirm PAGE the email links to; the page POSTs the token on a click. */
export function verifyUrlFor(token: string): string {
  return `${config.app.frontendUrl.replace(/\/+$/, '')}/alerts/confirm?token=${encodeURIComponent(token)}`;
}

/** A fresh signing secret (shown once) and its encrypted form for the row. */
export async function mintSigningSecret(orgId: string): Promise<{ secret: string; stored: string }> {
  const secret = `whsec_${randomBytes(32).toString('base64url')}`;
  return { secret, stored: JSON.stringify(await encryptSecret(secret, orgId)) };
}

/** Decrypt a stored signing secret. Throws when it cannot be read. */
export async function readSigningSecret(stored: string, orgId: string): Promise<string> {
  const blob: unknown = JSON.parse(stored);
  if (!isEncryptedBlob(blob)) throw new Error('signing secret is not an encrypted blob');
  return decryptSecret(blob, orgId);
}
