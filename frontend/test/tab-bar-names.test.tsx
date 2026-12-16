// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every tab bar is named, so a screen reader never announces an anonymous
 * "tab list" (or navigation) — the Reports page stacks a top bar and a sub-bar.
 * `TabBarProps.ariaLabel` is required, so tsc catches a new unnamed bar; these
 * cover the bars that had none.
 */

import { describe, it, expect } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { BuildsTabs } from '../src/components/ui/BuildsTabs';
import { BillingAdminTabs } from '../src/components/billing/BillingAdminTabs';

describe('tab bar names', () => {
  it('names the Builds views', () => {
    render(<BuildsTabs active="queue" />);
    expect(screen.getByRole('navigation', { name: 'Build views' })).toBeInTheDocument();
  });

  it('names the Billing admin views', () => {
    render(<BillingAdminTabs active="admin" />);
    expect(screen.getByRole('navigation', { name: 'Billing admin views' })).toBeInTheDocument();
  });
});
