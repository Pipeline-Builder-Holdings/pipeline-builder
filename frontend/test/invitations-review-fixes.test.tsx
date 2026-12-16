// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Invitations page review fixes.
 *
 *   - A bulk revoke's failures name the ADDRESS, not the invitation's internal
 *     id: "inv-7f3c…: already accepted" tells the admin nothing about who.
 *   - At the seat cap, the billing remedy is a link only where seats are bought:
 *     they pool at the account root, so a TEAM admin is told what to ask for
 *     rather than sent to a billing page that is not theirs (the rule the
 *     Members page already follows).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard, mockOrgHierarchy } from './helpers/pageMocks';
import InvitationsPage from '../src/components/invitations/InvitationsTab';
import { at } from './helpers/at';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
const mockRouter = { query: {}, pathname: '/dashboard/invitations', asPath: '/dashboard/invitations', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' } })));

const listInvitations = jest.fn<AnyFn>();
const revokeInvitation = jest.fn<AnyFn>();
const getOrganizationSeatUsage = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    sendInvitations: jest.fn<AnyFn>(),
    listInvitations: (...a: unknown[]) => listInvitations(...a),
    revokeInvitation: (...a: unknown[]) => revokeInvitation(...a),
    resendInvitation: jest.fn<AnyFn>(),
    getOrganizationSeatUsage: (...a: unknown[]) => getOrganizationSeatUsage(...a),
  },
}));

const invite = (id: string, email: string) => ({
  id, email, status: 'pending', role: 'member', invitationType: 'any',
  createdAt: '2026-11-01T00:00:00.000Z', expiresAt: '2026-12-31T00:00:00.000Z',
});

beforeEach(() => {
  jest.clearAllMocks();
  mockOrgHierarchy();
  mockAuthGuard({ isAdmin: true, can: () => true, user: { id: 'u1', organizationId: 'org-1' } });
  listInvitations.mockResolvedValue({ success: true, data: { invitations: [], pagination: { total: 0, offset: 0, limit: 25 } } });
  getOrganizationSeatUsage.mockResolvedValue({ success: true, data: { used: 1, limit: 3, tier: 'team' } });
});

describe('bulk revoke — what a failure names', () => {
  it('lists the failed invitation by its address', async () => {
    listInvitations.mockResolvedValue({ success: true, data: {
      invitations: [invite('inv-1', 'ok@example.com'), invite('inv-2', 'late@example.com')],
      pagination: { total: 2, offset: 0, limit: 25 },
    } });
    revokeInvitation.mockImplementation(async (id: string) => (
      id === 'inv-2' ? { success: false, message: 'already accepted' } : { success: true }
    ));
    render(<InvitationsPage />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select invitation for ok@example.com' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation for late@example.com' }));
    fireEvent.click(await screen.findByRole('button', { name: /^revoke 2$/i }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /delete/i }));

    expect(await screen.findByText('late@example.com: already accepted')).toBeInTheDocument();
    expect(screen.queryByText(/inv-2/)).not.toBeInTheDocument();
  });
});

describe('at the seat cap — where the billing remedy points', () => {
  async function openComposer() {
    render(<InvitationsPage />);
    await waitFor(() => expect(getOrganizationSeatUsage).toHaveBeenCalled());
    fireEvent.click(at(await screen.findAllByRole('button', { name: /send invitation/i }), 0));
    return screen.findByRole('dialog');
  }

  it('a root org admin gets the link to Billing', async () => {
    getOrganizationSeatUsage.mockResolvedValue({ success: true, data: { used: 3, limit: 3, tier: 'team' } });
    const dialog = await openComposer();
    expect(await within(dialog).findByRole('link', { name: /add a seat pack/i })).toHaveAttribute('href', '/dashboard/usage?tab=billing');
  });

  it('a team admin is told the remedy, without a link to a billing page that is the root\'s', async () => {
    mockOrgHierarchy({ parentOrgId: 'root-1', parentOrgName: 'Acme' });
    getOrganizationSeatUsage.mockResolvedValue({ success: true, data: { used: 3, limit: 3, tier: 'team' } });
    const dialog = await openComposer();
    expect(await within(dialog).findByText(/all 3 account seats are in use/i)).toHaveTextContent(/add a seat pack/i);
    expect(within(dialog).queryByRole('link', { name: /add a seat pack/i })).toBeNull();
  });
});
