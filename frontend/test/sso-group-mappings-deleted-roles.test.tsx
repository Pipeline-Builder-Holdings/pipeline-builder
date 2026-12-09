// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Editing a group mapping whose rule still names a role that has since been
 * deleted. The DTO's `roleIds` keeps the deleted id (only `roles` is hydrated
 * from live roles), and the editor offers no checkbox for it — so seeding the
 * draft from `roleIds` sent an id the person could neither see nor untick, and
 * the server refused every save with RL_ROLE_NOT_FOUND. The draft holds only
 * roles the editor can show.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SsoGroupMappings } from '../src/components/settings/SsoGroupMappings';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() })));

const listIdpGroupMappings = jest.fn<AnyFn>();
const updateIdpGroupMapping = jest.fn<AnyFn>();
const getOrganizationRoles = jest.fn<AnyFn>();

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listIdpGroupMappings: (...a: unknown[]) => listIdpGroupMappings(...a),
    updateIdpGroupMapping: (...a: unknown[]) => updateIdpGroupMapping(...a),
    getOrganizationRoles: (...a: unknown[]) => getOrganizationRoles(...a),
  },
}));

const role = (id: string, name: string) => ({ id, name, grantsRole: 'member', permissions: [], system: false, members: [] });

beforeEach(() => {
  jest.clearAllMocks();
  getOrganizationRoles.mockResolvedValue({ success: true, data: { roles: [role('r1', 'Engineering'), role('r2', 'Ops')] } });
  updateIdpGroupMapping.mockResolvedValue({ success: true, data: { mapping: {} } });
});

describe('SsoGroupMappings — a rule naming a deleted role', () => {
  it('sends only the live roles when the rule is edited', async () => {
    listIdpGroupMappings.mockResolvedValue({
      success: true,
      data: {
        mappings: [{
          id: 'm1', group: 'eng', roleIds: ['r1', 'gone'],
          roles: [{ id: 'r1', name: 'Engineering', grantsRole: 'member' }],
          scimManaged: false, updatedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
    });
    render(<SsoGroupMappings orgId="org-1" provider="generic-oidc" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit eng' }));
    fireEvent.click(screen.getByLabelText('Ops'));
    fireEvent.click(screen.getByRole('button', { name: /save mapping/i }));

    await waitFor(() => expect(updateIdpGroupMapping).toHaveBeenCalled());
    expect(updateIdpGroupMapping).toHaveBeenCalledWith('org-1', 'm1', { group: 'eng', roleIds: ['r1', 'r2'] });
  });

  it('cannot save a rule whose every role was deleted until a live role is ticked', async () => {
    listIdpGroupMappings.mockResolvedValue({
      success: true,
      data: {
        mappings: [{
          id: 'm1', group: 'eng', roleIds: ['gone'], roles: [],
          scimManaged: false, updatedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
    });
    render(<SsoGroupMappings orgId="org-1" provider="generic-oidc" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit eng' }));
    expect(screen.getByRole('button', { name: /save mapping/i })).toBeDisabled();
  });
});
