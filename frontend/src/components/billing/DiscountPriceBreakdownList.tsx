// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { formatCents } from '@/lib/format';
import type { DiscountPriceBreakdown } from '@/lib/api/domains/billing';

/** The itemized price a discount preview returns: one row per line item, the
 *  period total and any credit left over. `dense` is the admin modal's
 *  smaller, monospaced variant. */
export function DiscountPriceBreakdownList({ breakdown, dense = false }: { breakdown: DiscountPriceBreakdown; dense?: boolean }) {
  const row = `flex items-center justify-between ${dense ? 'gap-3 text-xs' : 'gap-4 text-sm'}`;
  const amount = `${dense ? 'font-mono ' : ''}tabular-nums text-right`;
  const money = (cents: number) => formatCents(cents, breakdown.currency);
  return (
    <dl className="mt-2 space-y-1">
      {(breakdown.items ?? []).map((item, i) => (
        <div key={i} className={row}>
          <dt className="text-fg-muted">{item.label}</dt>
          <dd className={`${dense ? 'text-fg-muted' : 'text-fg'} ${amount}`}>{money(item.cents)}</dd>
        </div>
      ))}
      <div className={`${row} border-t border-default pt-1 mt-1 font-medium`}>
        <dt className={dense ? 'text-fg-muted' : 'text-fg'}>Total ({breakdown.interval})</dt>
        <dd className={`text-fg ${amount}`}>{money(breakdown.totalCents)}</dd>
      </div>
      {breakdown.creditRemainingCents > 0 && (
        <div className={`flex items-center justify-between ${dense ? 'gap-3' : 'gap-4'} text-xs text-fg-muted`}>
          <dt>Credit remaining</dt>
          <dd className={amount}>{money(breakdown.creditRemainingCents)}</dd>
        </div>
      )}
    </dl>
  );
}
