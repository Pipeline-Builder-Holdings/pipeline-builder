// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Replaying a DLQ job moves it off the dead-letter queue, so the aggregate
 * status (the DLQ count badge and section header) is re-read along with the
 * DLQ list — like a failed-build retry — instead of staying stale until the
 * next poll.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import BuildQueuePage from '../pages/dashboard/build-queue';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/usePolling', () => ({ __esModule: true, usePolling: () => {} }));

const getQueueStatus = jest.fn<AnyFn>();
const replayDlqJob = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getQueueStatus: (...a: unknown[]) => getQueueStatus(...a),
    getQueueFailed: () => Promise.resolve({ data: { jobs: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } }),
    getQueueDlq: () => Promise.resolve({
      data: {
        jobs: [{ id: 'dlq-job-1', pluginName: 'rust', failedAt: '2026-01-01T00:00:00Z', error: 'boom' }],
        pagination: { total: 1, limit: 25, offset: 0, hasMore: false },
      },
    }),
    replayDlqJob: (...a: unknown[]) => replayDlqJob(...a),
  },
}));

beforeEach(() => {
  mockAuthGuard({ isSuperAdmin: true, user: { id: 'op', organizationId: 'system' }, can: () => true });
  getQueueStatus.mockReset().mockResolvedValue({
    data: { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0, dlq: { waiting: 1, active: 0, failed: 0, delayed: 0 } },
  });
  replayDlqJob.mockReset().mockResolvedValue({ success: true, data: { newJobId: 'new-1' } });
});

it('re-reads the queue status after a DLQ replay', async () => {
  render(<BuildQueuePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'View DLQ Jobs' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Replay/ }));
  const dialog = await screen.findByRole('dialog');
  const calls = getQueueStatus.mock.calls.length;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Replay' }));
  await waitFor(() => expect(replayDlqJob).toHaveBeenCalledWith('dlq-job-1'));
  await waitFor(() => expect(getQueueStatus.mock.calls.length).toBeGreaterThan(calls));
});

it('offers no Replay or Retry when the viewer cannot manage the queue (read-only impersonation)', async () => {
  mockAuthGuard({ isSuperAdmin: true, user: { id: 'op', organizationId: 'system' }, can: () => false });
  getQueueStatus.mockResolvedValue({
    data: { waiting: 0, active: 0, completed: 0, failed: 1, delayed: 0, dlq: { waiting: 1, active: 0, failed: 0, delayed: 0 } },
  });
  render(<BuildQueuePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'View DLQ Jobs' }));
  await screen.findByText('rust');
  expect(screen.queryByRole('button', { name: /^Replay/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Purge DLQ/ })).toBeNull();
});
