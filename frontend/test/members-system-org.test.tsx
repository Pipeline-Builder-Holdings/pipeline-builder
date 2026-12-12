// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Members in the SYSTEM org.
 *
 * Platform's `canManageOrgScope` refuses every member write on the system org
 * (add, remove, deactivate, Role assignment, transfer) to anyone but a super
 * admin — a permission delegated inside it, the seeded Admin Role included,
 * confers no authority over it. The roster itself is readable, so a system-org
 * admin who isn't a super admin still sees it, read-only: no control that can
 * only 403. A super admin there, and an admin of any other org, keep them.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import type { OrganizationMember } from '@/types';
import MembersTab from '../src/components/members/MembersTab';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

const mockRouter = { query: {}, pathname: '/dashboard/members', asPath: '/dashboard/members', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' }, organizations: [], refreshUser: jest.fn<AnyFn>(), switchOrganization: jest.fn<AnyFn>() })));

const mockApi: Record<string, jest.Mock<AnyFn>> = {};
jest.mock('@/lib/api', () => {
  const api = new Proxy({}, {
    get: (_t, key: string) => mockApi[key] ?? (() => Promise.resolve({ success: true, data: {} })),
  });
  return { __esModule: true, default: api, ApiError: class extends Error {} };
});

const SYSTEM_ORG = '000000000000000000000001';
const ADMIN_PERMS = ['members:manage', 'roles:manage', 'org_settings:write', 'invitations:manage'];
const BEE: OrganizationMember = {
  id: 'u2', username: 'bee', email: 'bee@acme.test', role: 'member',
  isOwner: false, isActive: true, isEmailVerified: true, joinedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};

function viewer(organizationId: string, isSuperAdmin = false) {
  mockAuthGuard({
    isAdmin: isSuperAdmin || organizationId !== SYSTEM_ORG,
    isSuperAdmin,
    user: { id: 'me', organizationId, role: 'owner', permissions: ADMIN_PERMS, isSuperAdmin },
    can: (p: string) => isSuperAdmin || ADMIN_PERMS.includes(p),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(mockApi)) delete mockApi[k];
  mockApi.getOrganizationMembers = jest.fn<AnyFn>().mockResolvedValue({
    success: true, data: { members: [BEE], pagination: { total: 1, limit: 25, offset: 0, hasMore: false } },
  });
});

const WRITE_CONTROLS = [
  /^add member$/i,
  /deactivate bee/i,
  /remove bee from the organization/i,
  /manage roles for bee/i,
  /transfer organization ownership to bee/i,
];

describe('Members in the system org', () => {
  it('shows a system-org admin who is not a super admin the roster with no member writes', async () => {
    viewer(SYSTEM_ORG);
    render(<MembersTab />);
    expect(await screen.findByText('bee')).toBeInTheDocument();
    for (const name of WRITE_CONTROLS) expect(screen.queryByRole('button', { name })).toBeNull();
    // Inviting is not tenancy-gated, so it stays.
    expect(screen.getByRole('button', { name: /invite user/i })).toBeInTheDocument();
  });

  it('keeps every member write for a super admin in the system org', async () => {
    viewer(SYSTEM_ORG, true);
    render(<MembersTab />);
    expect(await screen.findByText('bee')).toBeInTheDocument();
    for (const name of WRITE_CONTROLS) expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('keeps the member writes for an admin of a normal org', async () => {
    viewer('org-1');
    render(<MembersTab />);
    expect(await screen.findByText('bee')).toBeInTheDocument();
    for (const name of WRITE_CONTROLS) expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });
});
