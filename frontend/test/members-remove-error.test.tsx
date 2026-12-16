// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Members → remove a member: a refusal says WHY.
 *
 * The remove path replaced the server's reason with a bare "Failed to remove
 * member" — the one roster action that did (deactivate, transfer and the rest
 * all show the server's wording) — so an admin refused for a reason they could
 * act on was told nothing.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import type { OrganizationMember } from '@/types';
import MembersPage from '../src/components/members/MembersTab';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const mockRouter = { query: {}, pathname: '/dashboard/members', asPath: '/dashboard/members', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' }, organizations: [], refreshUser: jest.fn<AnyFn>(), switchOrganization: jest.fn<AnyFn>() })));

const mockApi: Record<string, jest.Mock<AnyFn>> = {};
jest.mock('@/lib/api', () => {
  const api = new Proxy({}, {
    get: (_t, key: string) => mockApi[key] ?? (() => Promise.resolve({ success: true, data: {} })),
  });
  return { __esModule: true, default: api };
});

const BEE: OrganizationMember = {
  id: 'u2', username: 'bee', email: 'bee@acme.test', role: 'member',
  isOwner: false, isActive: true, isEmailVerified: true, joinedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(mockApi)) delete mockApi[k];
  mockAuthGuard({
    isAdmin: true,
    user: { id: 'me', organizationId: 'org-1', role: 'admin', permissions: ['members:manage'] },
    can: (p: string) => p === 'members:manage',
  });
  mockApi.getOrganizationMembers = jest.fn<AnyFn>().mockResolvedValue({
    success: true, data: { members: [BEE], pagination: { total: 1, limit: 25, offset: 0, hasMore: false } },
  });
});

async function confirmRemove() {
  render(<MembersPage />);
  fireEvent.click(await screen.findByRole('button', { name: /remove bee from the organization/i }));
  fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
}

describe('removing a member', () => {
  it('shows the server\'s reason when the removal is refused', async () => {
    mockApi.removeMemberFromOrganization = jest.fn<AnyFn>().mockRejectedValue(new Error('bee still owns 2 teams — transfer them first'));
    await confirmRemove();
    expect(await screen.findByText(/still owns 2 teams/i)).toBeInTheDocument();
  });

  it('re-reads the roster once the removal lands', async () => {
    mockApi.removeMemberFromOrganization = jest.fn<AnyFn>().mockResolvedValue({ success: true });
    await confirmRemove();
    await waitFor(() => expect(mockApi.removeMemberFromOrganization).toHaveBeenCalledWith('org-1', 'u2'));
    await waitFor(() => expect(mockApi.getOrganizationMembers).toHaveBeenCalledTimes(2));
  });
});
