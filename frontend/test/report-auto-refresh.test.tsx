// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The reports auto-refresh cadence says which option is on — to a screen
 * reader too (a named group of pressed/unpressed buttons), not by colour only.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AutoRefresh } from '../src/components/reports/ReportHelpers';

describe('AutoRefresh', () => {
  it('is a named group whose buttons expose the chosen cadence', () => {
    render(<AutoRefresh onRefresh={jest.fn<AnyFn>()} loading={false} />);
    const group = screen.getByRole('group', { name: 'Auto-refresh' });
    expect(within(group).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: '5m' }));
    expect(within(group).getByRole('button', { name: '5m' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'false');
  });
});
