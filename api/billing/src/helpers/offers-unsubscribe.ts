// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * One-click unsubscribe for offer email (RFC 8058).
 *
 * Gmail's and Yahoo's bulk-sender rules require it on promotional mail, and an
 * offer is promotional: without it the offer is junked, and so, in time, is
 * every transactional mail from the same sender.
 *
 * The token is RANDOM and stored as a hash on the offer row it was mailed with
 * (`unsubscribeTokenHash`), with an expiry. Not a signed token: a signature
 * would need a key both sides share or a service key whose token is also a
 * bearer credential, while a stored random token is unforgeable, revocable and
 * names exactly one account. Redeeming it switches the account's
 * `offersEnabled` off in quota, the same switch the settings card flips.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createLogger, emitCounter, getServiceAuthHeader } from '@pipeline-builder/api-core';
import { config } from '../config.js';
import { optOutOfOffers } from './downstream-client.js';
import { Offer } from '../models/offer.js';

const logger = createLogger('offers-unsubscribe');

/** How long an emailed unsubscribe link keeps working. Well past the offer's own life. */
export const UNSUBSCRIBE_TOKEN_TTL_DAYS = 90;

/** The shape a token must have before it is looked up (32 random bytes, base64url). */
export const UNSUBSCRIBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function hashUnsubscribeToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A fresh token, its hash for the row, and when it expires. */
export function mintUnsubscribeToken(now: Date = new Date()): { token: string; hash: string; expiresAt: Date } {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    hash: hashUnsubscribeToken(token),
    expiresAt: new Date(now.getTime() + UNSUBSCRIBE_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
  };
}

/**
 * The public one-click endpoint for `token`, or null when this deployment has
 * no public URL (`PLATFORM_FRONTEND_URL` unset): the mail then goes without
 * the header rather than with a link that leads nowhere.
 */
export function offerUnsubscribeUrl(token: string): string | null {
  const base = config.frontendUrl.replace(/\/+$/, '');
  if (!base) return null;
  return `${base}/api/billing/offers/unsubscribe?token=${encodeURIComponent(token)}`;
}

/**
 * Redeem a token: `done` when the account's offers are now off, `unknown` for
 * a token that matches no live row (expired, never issued), `failed` when
 * quota could not be told. Never throws.
 */
export async function redeemUnsubscribeToken(token: string, now: Date = new Date()): Promise<'done' | 'unknown' | 'failed'> {
  try {
    const offer = await Offer.findOne({
      unsubscribeTokenHash: hashUnsubscribeToken(token),
      unsubscribeExpiresAt: { $gt: now },
    }).select({ orgId: 1 }).lean();
    if (!offer) {
      emitCounter('billing_offer_unsubscribes_total', { outcome: 'unknown' });
      return 'unknown';
    }
    const ok = await optOutOfOffers(
      offer.orgId,
      getServiceAuthHeader({ serviceName: 'billing', orgId: offer.orgId, role: 'member' }),
    );
    emitCounter('billing_offer_unsubscribes_total', { outcome: ok ? 'done' : 'failed' });
    return ok ? 'done' : 'failed';
  } catch (err) {
    logger.warn('Offer unsubscribe failed', { error: err instanceof Error ? err.message : String(err) });
    emitCounter('billing_offer_unsubscribes_total', { outcome: 'failed' });
    return 'failed';
  }
}
