// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Apply-discount preview belongs to the org it was asked for. A preview
 * still in flight when the operator picks another org must not land under the
 * new pick — it would show one org's price effect as another's.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act } from '@testing-library/react';

const previewDiscountForOrg = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    previewDiscountForOrg: (...a: unknown[]) => previewDiscountForOrg(...a),
    applyDiscountToOrg: jest.fn<AnyFn>(),
  },
}));
jest.mock('@/components/ui/OrgPicker', () => ({
  __esModule: true,
  OrgPicker: ({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) => (
    <input id={id} aria-label="Target organization" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import { ApplyDiscountModal } from '@/components/discounts/ApplyDiscountModal';
import type { Discount } from '@/types';

const discount: Discount = {
  id: 'd1', value: 10, unit: 'percent', currency: 'usd', kind: 'onetime', timesRedeemed: 0, isActive: true, appliesToTiers: [],
};

const preview = (applied: string) => ({
  success: true,
  data: { applied, priceBreakdown: { items: [], totalCents: 0, currency: 'usd', interval: 'monthly', creditRemainingCents: 0 } },
});

beforeEach(() => { jest.clearAllMocks(); });

describe('ApplyDiscountModal preview', () => {
  it('drops a preview that lands after the target org changed', async () => {
    let resolve!: (v: unknown) => void;
    previewDiscountForOrg.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    render(<ApplyDiscountModal discount={discount} onClose={() => {}} onApplied={() => {}} />);
    fireEvent.change(screen.getByLabelText('Target organization'), { target: { value: 'org-a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(screen.getByLabelText('Target organization'), { target: { value: 'org-b' } });
    await act(async () => { resolve(preview('10% off for org-a')); });
    expect(screen.queryByText('10% off for org-a')).not.toBeInTheDocument();
  });

  it('shows the preview for the org still selected', async () => {
    previewDiscountForOrg.mockResolvedValueOnce(preview('10% off for org-a'));
    render(<ApplyDiscountModal discount={discount} onClose={() => {}} onApplied={() => {}} />);
    fireEvent.change(screen.getByLabelText('Target organization'), { target: { value: 'org-a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('10% off for org-a')).toBeInTheDocument();
  });

});
