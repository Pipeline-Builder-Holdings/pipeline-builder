// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every sysadmin link to an org's detail page encodes the org id: an id is a
 * path segment, so `/`, `?` or `#` in it must not end up as path or query syntax.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn(), error: jest.fn(), warning: jest.fn(), info: jest.fn() })));
const listOrgIdpConfigs = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listOrgIdpConfigs: (...a: unknown[]) => listOrgIdpConfigs(...a) },
}));

import { OrgHierarchyCard } from '../src/components/admin/org-detail/OrgHierarchyCard';
import { OrgSeatsCard } from '../src/components/admin/org-detail/OrgSeatsCard';
import { OrgIdpRosterPanel } from '../src/components/admin/OrgIdpRosterPanel';
import { adminOrgHref } from '../src/lib/admin-org-href';
import type { OrganizationDetail } from '../src/lib/api/domains/organizations-lifecycle';

const ODD_ID = 'team/1?x#y';
const ENCODED = '/dashboard/admin/orgs/team%2F1%3Fx%23y';

const base = (over: Partial<OrganizationDetail> = {}): OrganizationDetail => ({
  id: 'org-9', name: 'Platform', ownerId: 'u', memberCount: 3, createdAt: '', updatedAt: '', members: [], ...over,
});

describe('adminOrgHref', () => {
  it('encodes the id and appends the query', () => {
    expect(adminOrgHref(ODD_ID)).toBe(ENCODED);
    expect(adminOrgHref('org-9', { edit: 'idp' })).toBe('/dashboard/admin/orgs/org-9?edit=idp');
  });
});

describe('org detail links encode the org id', () => {
  it('Hierarchy: the parent and each team', () => {
    const { unmount } = render(<OrgHierarchyCard org={base({ parentOrgId: ODD_ID, parentOrgName: 'Acme' })} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', ENCODED);
    unmount();
    render(<OrgHierarchyCard org={base({ teams: [{ orgId: ODD_ID, orgName: 'Data' }] })} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('link', { name: 'Data' })).toHaveAttribute('href', ENCODED);
  });

  it('Seats: a team\'s account', () => {
    render(<OrgSeatsCard org={base({ parentOrgId: ODD_ID, parentOrgName: 'Acme' })} seatUsage={{ limit: 25, used: 7 }} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', ENCODED);
  });

  it('IdP roster: the org\'s IdP editor', async () => {
    listOrgIdpConfigs.mockResolvedValue({ success: true, data: { configs: [{ orgId: ODD_ID, protocol: 'oidc', provider: 'okta', hasClientSecret: true, samlCertificates: [], allowedEmailDomains: [], enabled: true }] } });
    render(<OrgIdpRosterPanel enabled />);
    expect(await screen.findByRole('link', { name: /Edit/ })).toHaveAttribute('href', `${ENCODED}?edit=idp`);
  });
});
