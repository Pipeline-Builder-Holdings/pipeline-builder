// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * /dashboard/observability/audit-activity resolves the seeded "Audit Activity"
 * dashboard (ops-center's audit-activity.json) by name and replaces itself with
 * it, passing the audit filters through. It looked for "Audit activity", which
 * no seeded row is called, so every link to it ended on "could not find".
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
const replace = jest.fn<AnyFn>();
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, pathname: '/dashboard/observability/audit-activity', query: { event: 'user.login', id: 'x' }, replace, push: jest.fn(),
})));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listDashboards: async () => ({
      data: { dashboards: [{ id: 'd-plat', name: 'Platform Overview' }, { id: 'd-audit', name: 'Audit Activity' }] },
    }),
  },
}));

import AuditActivityResolver from '../pages/dashboard/observability/audit-activity';

beforeEach(() => {
  replace.mockClear();
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, isAuthenticated: true });
});

describe('Audit activity resolver', () => {
  it('replaces itself with the seeded Audit Activity dashboard, keeping the filters', async () => {
    render(<AuditActivityResolver />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith({
      pathname: '/dashboard/observability/d-audit',
      query: { event: 'user.login' },
    }));
  });
});
