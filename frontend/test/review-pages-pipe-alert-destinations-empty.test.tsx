// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Alert destinations, empty list: a viewer who can add one is pointed at the
 * Add destination button; a read-only viewer (no observability:write — no
 * button) is not told to click a control that isn't there.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/RecentlyDeletedPanel', () => ({ __esModule: true, RecentlyDeletedPanel: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule());

const listAlertDestinations = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listAlertDestinations: (...a: unknown[]) => listAlertDestinations(...a) },
}));

import AlertDestinationsPage from '../pages/dashboard/observability/alert-destinations';

beforeEach(() => {
  jest.clearAllMocks();
  listAlertDestinations.mockResolvedValue({ success: true, data: { destinations: [] } });
});

it('does not tell a read-only viewer to click Add destination', async () => {
  mockAuthGuard({ can: () => false });
  render(<AlertDestinationsPage />);
  expect(await screen.findByText('No destinations configured yet')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /add destination/i })).not.toBeInTheDocument();
  expect(screen.queryByText(/add destination/i)).not.toBeInTheDocument();
});

it('points a writer at the Add destination button', async () => {
  mockAuthGuard({ can: (p: string) => p === 'observability:write' });
  render(<AlertDestinationsPage />);
  expect(await screen.findByText('No destinations configured yet')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /add destination/i })).toBeInTheDocument();
  expect(screen.getByText(/Click “Add destination” above/)).toBeInTheDocument();
});
