// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The staff support queue:
 *  - says nothing about the queue ("Nothing waiting") until the first read
 *    has answered;
 *  - reports a refused per-case or bulk action instead of dropping it as an
 *    unhandled rejection that leaves the operator thinking it worked.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/message/SupportCaseNotes', () => ({ __esModule: true, SupportCaseNotes: () => null }));
jest.mock('@/components/message/CannedResponseManager', () => ({ __esModule: true, CannedResponseManager: () => null }));

const api = {
  getSupportQueue: jest.fn<AnyFn>(),
  assignSupportCase: jest.fn<AnyFn>(),
  bulkSupportCases: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import SupportQueuePage from '../pages/dashboard/admin/support';

const row = { threadId: 'q1', orgId: 'org-1', displayNumber: 1, status: 'open', severity: 'normal', level: 'support_standard', assignedTo: null, waitingSeconds: 600, firstResponseAt: null };

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ user: { id: 'u1', organizationId: 'system' }, can: () => true });
  api.getSupportQueue.mockResolvedValue({ success: true, data: { cases: [row], hasMore: false } });
});

describe('support queue', () => {
  it('does not claim the queue is empty while the first read is in flight', () => {
    api.getSupportQueue.mockReturnValue(new Promise(() => {}));
    render(<SupportQueuePage />);
    expect(screen.queryByText('Nothing waiting')).not.toBeInTheDocument();
  });

  it('reports a refused Take case', async () => {
    api.assignSupportCase.mockRejectedValue(new Error('case already taken'));
    render(<SupportQueuePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Take case' }));
    await waitFor(() => expect(pageToast.error).toHaveBeenCalledWith(expect.stringContaining('case already taken')));
    expect(screen.getByRole('button', { name: 'Take case' })).not.toBeDisabled();
  });

  it('reports a refused bulk action and keeps the selection', async () => {
    api.bulkSupportCases.mockRejectedValue(new Error('bulk refused'));
    render(<SupportQueuePage />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select case 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close all' }));
    await waitFor(() => expect(pageToast.error).toHaveBeenCalledWith(expect.stringContaining('bulk refused')));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('locks every case action in a read-only session, which may still read the queue', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'system' }, isReadOnly: true, can: () => false });
    render(<SupportQueuePage />);
    expect(await screen.findByRole('button', { name: 'Take case' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('combobox', { name: 'Severity for case 1' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select case 1' }));
    for (const name of ['Take all', 'Release all', 'Close all']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    }
  });
});
