// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The itemized bill re-reads on the shared `subscription` invalidation that
 * every billing write already fires (`useBillingActions.reloadAll`), rather
 * than on a counter the page has to remember to bump.
 */
import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, waitFor } from '@testing-library/react';

const getCurrentCharges = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getCurrentCharges: (...a: unknown[]) => getCurrentCharges(...a) },
}));

import { CurrentChargesCard } from '../src/components/billing/CurrentChargesCard';
import { invalidate } from '../src/lib/api-cache';

const bill = (totalCents: number) => ({
  success: true,
  data: { priceBreakdown: { items: [{ label: 'Pro', quantity: 1, cents: totalCents }], totalCents, currency: 'usd', interval: 'month' } },
});

describe('CurrentChargesCard', () => {
  it('re-reads the bill when a billing write invalidates the subscription', async () => {
    getCurrentCharges.mockResolvedValueOnce(bill(1000)).mockResolvedValueOnce(bill(2500));
    render(<CurrentChargesCard />);
    await waitFor(() => expect(screen.getAllByText('$10.00').length).toBeGreaterThan(0));

    act(() => { invalidate.subscription(); });

    await waitFor(() => expect(screen.getAllByText('$25.00').length).toBeGreaterThan(0));
    expect(getCurrentCharges).toHaveBeenCalledTimes(2);
  });
});
