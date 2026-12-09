// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Users page: a user deleted from its own row stops being part of the bulk
 * selection. Left in, the banner kept counting them and the next bulk delete
 * sent an id that no longer exists, reported back as a failure.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import UsersPage from '../pages/dashboard/users';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const mockRouter = { query: {}, pathname: '/dashboard/users', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, onClose }: { onConfirmed: (t: string) => Promise<void>; onClose: () => void }) => (
    <button type="button" onClick={async () => { await onConfirmed('tok'); onClose(); }}>Confirm step-up</button>
  ),
}));

const users = [
  { id: 'a', username: 'alice', email: 'alice@example.com', role: 'member', organizationId: '' },
  { id: 'b', username: 'bob', email: 'bob@example.com', role: 'member', organizationId: '' },
];
const mockDelete = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const overrides: Record<string, unknown> = {
    listUsers: () => Promise.resolve({ success: true, data: { users, pagination: { total: 2, limit: 25, offset: 0, hasMore: false } } }),
    deleteUserById: (...a: unknown[]) => mockDelete(...a),
  };
  const api = new Proxy({}, { get: (_t, k: string) => overrides[k] ?? (() => Promise.resolve({ success: true, data: {} })) });
  return { __esModule: true, default: api, ApiError: class extends Error {} };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockDelete.mockResolvedValue({ success: true });
  mockAuthGuard({ isSuperAdmin: true, isAdmin: true, user: { id: 'op', organizationId: 'system' } });
});

describe('UsersPage — single delete and the bulk selection', () => {
  it('drops the deleted user from the selection and keeps the others', async () => {
    render(<UsersPage />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select alice@example.com' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select bob@example.com' }));
    expect(screen.getByText(/selected/)).toHaveTextContent('2 users selected');

    const row = screen.getByText('alice@example.com').closest('tr')!;
    fireEvent.click(row.querySelector('button.action-link-danger')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm step-up' }));

    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('a', 'tok'));
    await waitFor(() => expect(screen.getByText(/selected/)).toHaveTextContent('1 user selected'));
  });
});
