// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Each service account carries five row actions (Details, Edit, Disable, New
 * key, Delete). Their group did not wrap, so on a phone-width card (about
 * 330px of content) the row ran past the card's edge and the last actions —
 * Delete among them — were cut off. The group wraps.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { ServiceAccountsSection } from '../src/components/settings/ServiceAccountsSection';

const listServiceAccounts = jest.fn<AnyFn>();
const getOrganizationRoles = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listServiceAccounts: (...a: unknown[]) => listServiceAccounts(...a),
    getOrganizationRoles: (...a: unknown[]) => getOrganizationRoles(...a),
  },
}));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

beforeEach(() => {
  jest.clearAllMocks();
  listServiceAccounts.mockResolvedValue({
    success: true,
    data: {
      serviceAccounts: [{
        id: 'sa-1', organizationId: 'org-1', name: 'ci-deploy', description: '', roles: [], permissions: [],
        tokenBudget: -1, usage: { exchanges: 0, resetAt: '2026-12-31T00:00:00Z' }, disabled: false, createdBy: 'u1',
        createdByEmail: 'a@example.com', createdAt: '2026-12-01T00:00:00Z', lastUsedAt: null, keys: [], seatsConsumed: 0,
      }],
      billing: null,
    },
  });
  getOrganizationRoles.mockResolvedValue({ success: true, data: { roles: [] } });
});

describe('ServiceAccountsSection — row actions on a narrow screen', () => {
  it('lets the five account actions wrap onto another line', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    const del = await screen.findByRole('button', { name: /delete/i });
    const group = del.parentElement as HTMLElement;
    expect(group).toContainElement(screen.getByRole('button', { name: /details/i }));
    expect(group).toHaveClass('flex-wrap');
  });
});
