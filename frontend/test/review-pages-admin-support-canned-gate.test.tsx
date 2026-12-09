// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The support queue's read gate is `support_cases:write`; the canned-reply
 * library on it writes under `support_content:write`, a different permission.
 * The page mounts the library only for a holder of the latter.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/message/SupportCaseNotes', () => ({ __esModule: true, SupportCaseNotes: () => null }));
jest.mock('@/components/message/CannedResponseManager', () => ({ __esModule: true, CannedResponseManager: () => <div>canned-manager</div> }));

const getSupportQueue = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (k === 'getSupportQueue' ? getSupportQueue : () => Promise.resolve({ success: true, data: {} })) }),
}));

import SupportQueuePage from '../pages/dashboard/admin/support';

beforeEach(() => {
  getSupportQueue.mockResolvedValue({ success: true, data: { cases: [], hasMore: false } });
});

describe('support queue — canned-reply library gate', () => {
  it('is not mounted for a support_cases:write holder without support_content:write', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'system' }, can: (p: string) => p === 'support_cases:write' });
    render(<SupportQueuePage />);
    await screen.findByText('Nothing waiting');
    expect(screen.queryByText('canned-manager')).not.toBeInTheDocument();
  });

  it('is mounted for a support_content:write holder', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'system' }, can: () => true });
    render(<SupportQueuePage />);
    await screen.findByText('Nothing waiting');
    expect(screen.getByText('canned-manager')).toBeInTheDocument();
  });
});
