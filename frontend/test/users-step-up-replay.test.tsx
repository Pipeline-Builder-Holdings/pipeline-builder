// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Users page (sysadmin): a step-up write refused again (the token raced its
 * expiry) is taken over and REPLAYED by the global step-up dialog. Grant/revoke
 * platform-admin and bulk delete used to put "Failed to …" on the page for a
 * write that then went through, and never refreshed the list — or, for the bulk
 * delete, kept the deleted users selected for the next click to replay.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { StepUpRequiredError } from '../src/lib/api/errors';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ query: {}, pathname: '/dashboard/users', isReady: true, replace: jest.fn(), push: jest.fn() })));
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed }: { onConfirmed: (t: string) => void }) => (
    <button type="button" onClick={() => onConfirmed('step-up-token')}>Confirm step-up</button>
  ),
}));
jest.mock('@/components/ui/OrgPicker', () => ({ __esModule: true, OrgPicker: () => null }));

const users = [
  { id: 'a', username: 'alice', email: 'alice@acme.com', role: 'member', organizationId: 'org-a', isEmailVerified: true, isSuperAdmin: false },
  { id: 'b', username: 'bob', email: 'bob@acme.com', role: 'member', organizationId: 'org-a', isEmailVerified: true, isSuperAdmin: false },
];
const listUsers = jest.fn<AnyFn>();
const mockApi: Record<string, jest.Mock<AnyFn>> = {};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, {
    get: (_t, k: string) => (k === 'listUsers' ? listUsers : mockApi[k] ?? (() => Promise.resolve({ success: true, data: {} }))),
  }),
}));

import UsersPage from '../pages/dashboard/users';

function replayed(replay: unknown): StepUpRequiredError {
  const err = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
  err.attachResume(Promise.resolve(replay));
  return err;
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(mockApi)) delete mockApi[k];
  listUsers.mockResolvedValue({ success: true, data: { users, pagination: { total: 2, limit: 25, offset: 0, hasMore: false } } });
  mockAuthGuard({ isSuperAdmin: true, isAdmin: true, user: { id: 'op', organizationId: 'system' }, can: () => true });
});

describe('users — step-up replay', () => {
  it('Grant platform-admin: no error, and the list re-reads when the replay lands', async () => {
    mockApi.addUserGrant = jest.fn<AnyFn>().mockRejectedValue(replayed({ success: true }));
    render(<UsersPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Grant admin' }))[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm step-up' }));
    await waitFor(() => expect(listUsers).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/failed to grant/i)).not.toBeInTheDocument();
  });

  it('Bulk delete: no error, the result is reported, and deleted users leave the selection', async () => {
    mockApi.bulkDeleteUsers = jest.fn<AnyFn>().mockRejectedValue(replayed({
      success: true,
      data: { results: [{ id: 'a', ok: true }], summary: { deleted: 1, failed: 0 } },
    }));
    render(<UsersPage />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select alice@acme.com' }));
    fireEvent.click(screen.getByRole('button', { name: /^delete 1$/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm step-up' }));
    await waitFor(() => expect(screen.getByText(/bulk delete finished/i)).toBeInTheDocument());
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/bulk delete failed/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^delete 1$/i })).not.toBeInTheDocument();
  });
});
