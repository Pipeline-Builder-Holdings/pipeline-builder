// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The per-row tier picker: Continue only once a DIFFERENT tier is picked. */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChangeTierDialog } from '@/components/organizations/ChangeTierDialog';
import type { Organization } from '@/types';

const org = (tier?: Organization['tier']) => ({ id: 'o1', name: 'Acme', tier } as Organization);

describe('ChangeTierDialog', () => {
  it('keeps Continue off while the picked tier is the one shown as current (tier not on the row)', () => {
    const onSelect = jest.fn();
    render(<ChangeTierDialog org={org()} onClose={jest.fn()} onSelect={onSelect} />);
    const cont = screen.getByRole('button', { name: 'Continue' });
    expect(cont).toBeDisabled();
    fireEvent.click(cont);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('hands over a different tier', () => {
    const onSelect = jest.fn();
    render(<ChangeTierDialog org={org('developer')} onClose={jest.fn()} onSelect={onSelect} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Tier' }), { target: { value: 'pro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onSelect).toHaveBeenCalledWith('pro');
  });
});
