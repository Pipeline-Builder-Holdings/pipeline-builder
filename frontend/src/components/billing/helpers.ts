// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { formatCents } from '@/lib/format';
import type { BillingInterval } from '@/types';

/** Default plan/tier id used as the pre-selected option on signup + onboarding. */
export const DEFAULT_PLAN_ID = 'developer';

/**
 * Formats a price in cents of `currency` (the lower-case ISO code the billing
 * response names) as a display string. `0` renders as "Free"; pass
 * `{ suffix: '/mo' }` for the per-month form used on the pickers.
 */
export function formatPrice(cents: number, currency: string, opts?: { suffix?: string }): string {
  if (cents === 0) return 'Free';
  return `${formatCents(cents, currency)}${opts?.suffix ?? ''}`;
}

/** How each billing interval reads: "per year", "$12/yr". */
const INTERVAL_UNIT = {
  monthly: { long: 'month', short: 'mo' },
  annual: { long: 'year', short: 'yr' },
} as const satisfies Record<BillingInterval, { long: string; short: string }>;

/** The unit words for `interval`; anything but `annual` reads as monthly. */
export function intervalUnit(interval: string): (typeof INTERVAL_UNIT)[BillingInterval] {
  return INTERVAL_UNIT[interval === 'annual' ? 'annual' : 'monthly'];
}
