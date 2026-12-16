// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { formatCents } from '@/lib/format';
import type { Discount } from '@/types';

/** Human-readable discount amount+kind, e.g. "50% one-time", "$25.00 recurring",
 *  "$100.00 credit". `value` is percent-points for `percent`, else whole CENTS —
 *  so dollar/credit amounts go through `formatCents`. */
export function formatDiscount(d: Discount): string {
  const amount = d.unit === 'percent' ? `${d.value}%` : formatCents(d.value, d.currency);
  return `${amount} ${DISCOUNT_KIND_LABEL[d.kind]}`;
}

const DISCOUNT_KIND_LABEL = {
  onetime: 'one-time',
  recurring: 'recurring',
  credit: 'credit',
} as const satisfies Record<Discount['kind'], string>;

/** The most redemptions one discount may cap at (billing's schema ceiling). */
const MAX_REDEMPTIONS_CEILING = 1_000_000;

/** Whether `n` is a redemption cap billing accepts: a whole number in 1…1,000,000
 *  (`z.number().int().min(1).max(1_000_000)`), so the form refuses what the
 *  server would answer with a generic 400. */
export function isValidMaxRedemptions(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= MAX_REDEMPTIONS_CEILING;
}
