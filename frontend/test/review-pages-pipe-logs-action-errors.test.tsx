// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Logs page action errors (raw view, download, context): the banner can be
 * dismissed, and a context re-read that fails while the Context dialog is open
 * is reported inside that dialog — not only on the page behind it.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import LogsPage from '../pages/dashboard/logs';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/observability/LogVolumeChart', () => ({ __esModule: true, LogVolumeChart: () => null }));

const ENTRY = { time: 1_700_000_000_000, line: 'connection refused', labels: { level: 'error', service: 'platform', orgId: 'org-1' } };

const logSearch = jest.fn<AnyFn>();
const logVolume = jest.fn<AnyFn>();
const logContext = jest.fn<AnyFn>();
const logExport = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    logSearch: (...a: unknown[]) => logSearch(...a),
    logVolume: (...a: unknown[]) => logVolume(...a),
    logContext: (...a: unknown[]) => logContext(...a),
    logExport: (...a: unknown[]) => logExport(...a),
  },
}));
jest.mock('@/lib/download', () => ({ __esModule: true, triggerBlobDownload: jest.fn<AnyFn>() }));

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ isAuthenticated: true, user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  logSearch.mockResolvedValue({ data: { entries: [ENTRY], window: { from: 0, to: 1, clamped: false } } });
  logVolume.mockResolvedValue({ data: { series: [], step: 60 } });
  logContext.mockResolvedValue({ data: { before: [], after: [] } });
  logExport.mockRejectedValue(new Error('export refused'));
});

it('lets the person dismiss an action error', async () => {
  render(<LogsPage />);
  await screen.findByText('connection refused');
  fireEvent.click(screen.getByRole('button', { name: '.log' }));
  expect(await screen.findByText('export refused')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText('export refused')).not.toBeInTheDocument();
});

it('reports a failed context re-read inside the open Context dialog', async () => {
  render(<LogsPage />);
  await screen.findByText('connection refused');
  fireEvent.click(screen.getByRole('button', { name: /show log entry details/i }));
  fireEvent.click(screen.getByRole('button', { name: /show context/i }));
  const dialog = await screen.findByRole('dialog', { name: /^context$/i });
  logContext.mockRejectedValueOnce(new Error('context window too wide'));
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Context window' }), { target: { value: '600000' } });
  await waitFor(() => expect(within(dialog).getByText('context window too wide')).toBeInTheDocument());
});
