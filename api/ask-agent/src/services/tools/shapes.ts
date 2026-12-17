// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Result shapes more than one tool module returns (rule R3/R4): one definition
 * each, so `check_quota_headroom` and `usage_spend` (both read `GET /quotas`),
 * or `diagnose_installs` and `my_requests` (both list installs), cannot drift.
 */

import { asRecord } from '../tool-helpers.js';
import type { Unavailable } from '../tool-helpers.js';

/** The most rows any one diagnosis or platform-read list puts in front of the model (rule R4). */
export const MAX_ROWS = 20;

/** A quota dimension is "at risk" once no more than this share of its limit remains. */
const AT_RISK_REMAINING_SHARE = 0.1;

/** One quota dimension as the model reads it. */
export interface QuotaDimension {
  type: string;
  limit: unknown;
  used: unknown;
  remaining: unknown;
  unlimited: boolean;
  resetAt: unknown;
}

/**
 * The org's `GET /quotas` answer (`{ quota: { tier, quotas } }`, or the bare
 * quota): its tier, every dimension, and the dimensions near their cap — named,
 * so the model does not do arithmetic to answer "are we about to run out?".
 */
export function quotaHeadroom(value: unknown): { tier: unknown; dimensions: QuotaDimension[]; atRisk: string[] } {
  const q = asRecord(asRecord(value).quota ?? value);
  const dimensions = Object.entries(asRecord(q.quotas)).map(([type, v]): QuotaDimension => {
    const s = asRecord(v);
    return {
      type,
      limit: s.limit,
      used: s.used,
      remaining: s.remaining,
      unlimited: s.unlimited === true || s.limit === -1,
      resetAt: s.resetAt ?? null,
    };
  });
  return {
    tier: q.tier ?? null,
    dimensions,
    atRisk: dimensions.filter((d) => !d.unlimited && typeof d.remaining === 'number' && typeof d.limit === 'number'
      && d.limit > 0 && d.remaining <= d.limit * AT_RISK_REMAINING_SHARE).map((d) => d.type),
  };
}

/** An install row's listing, as `publisher/name`. */
export function listingRef(install: Record<string, unknown>): string {
  return `${String(install.publisherHandle ?? '')}/${String(install.name ?? '')}`;
}

/**
 * A failed read in one sentence, for the text of a declined draft or a
 * proposal's `unavailable` note: our fixed wording for its kind (plus the
 * permission it named) — never the error's own text, which names the peer's
 * method and path (rule R2).
 */
export function unavailableText(u: Unavailable): string {
  return `${u.message ?? 'The read failed.'}${u.permission ? ` (needs ${u.permission})` : ''}`;
}
