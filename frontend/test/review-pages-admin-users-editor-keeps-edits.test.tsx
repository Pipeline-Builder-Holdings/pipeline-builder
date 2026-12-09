// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Users page re-reads an opened user (`GET /users/:id`) and again after a
 * feature-override save. That fresh record must refresh only the fields the
 * admin has NOT touched: a read landing after they started typing must not
 * silently throw their unsaved edits away.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import UsersPage from '../pages/dashboard/users';
import { at } from './helpers/at';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const mockRouter = { query: {}, pathname: '/dashboard/users', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

jest.mock('@/components/users/EditUserModal', () => ({
  __esModule: true,
  EditUserModal: ({ editingUser, editUsername, onEditUsernameChange, editEmail, onFeatureSaved }: {
    editingUser: { email: string } | null;
    editUsername: string;
    onEditUsernameChange: (v: string) => void;
    editEmail: string;
    onFeatureSaved: () => void;
  }) => (editingUser ? (
    <div>
      <input aria-label="Username" value={editUsername} onChange={(e) => onEditUsernameChange(e.target.value)} />
      <p>Email {editEmail}</p>
      <button type="button" onClick={onFeatureSaved}>Feature saved</button>
    </div>
  ) : null),
}));

const users = [{ id: 'a', username: 'alice', email: 'alice@old.example', role: 'member', organizationId: '' }];
const mockGetUser = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const overrides: Record<string, unknown> = {
    listUsers: () => Promise.resolve({ success: true, data: { users, pagination: { total: 1, limit: 25, offset: 0, hasMore: false } } }),
    getUser: (...a: unknown[]) => mockGetUser(...a),
  };
  const api = new Proxy({}, { get: (_t, k: string) => overrides[k] ?? (() => Promise.resolve({ success: true, data: {} })) });
  return { __esModule: true, default: api, ApiError: class extends Error {} };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ isSuperAdmin: true, isAdmin: true, user: { id: 'op', organizationId: 'system' } });
});

describe('UsersPage — a fresh read keeps the admin\'s unsaved edits', () => {
  it('a late GET /users/:id refreshes untouched fields but keeps a typed username', async () => {
    let resolve!: (v: unknown) => void;
    mockGetUser.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<UsersPage />);
    fireEvent.click(at(await screen.findAllByRole('button', { name: 'Edit' }), 0));

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice-renamed' } });
    await act(async () => {
      resolve({ success: true, data: { user: { id: 'a', username: 'alice', email: 'alice@new.example', role: 'member' } } });
    });

    expect(await screen.findByText('Email alice@new.example')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveValue('alice-renamed');
  });

  it('the refetch after a feature-override save keeps a typed username', async () => {
    mockGetUser.mockResolvedValue({ success: true, data: { user: { id: 'a', username: 'alice', email: 'alice@old.example', role: 'member' } } });
    render(<UsersPage />);
    fireEvent.click(at(await screen.findAllByRole('button', { name: 'Edit' }), 0));
    await act(async () => {});

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice-renamed' } });
    mockGetUser.mockResolvedValue({ success: true, data: { user: { id: 'a', username: 'alice', email: 'alice@x.example', role: 'member' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Feature saved' }));

    expect(await screen.findByText('Email alice@x.example')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveValue('alice-renamed');
  });
});
