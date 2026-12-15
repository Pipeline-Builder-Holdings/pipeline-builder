// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Single sign-on under READ-ONLY impersonation: the group-mapping
 * and SCIM cards stay visible, disabled. They were gated on `can()`, which is
 * false for every mutation permission in a read-only session — so a sysadmin
 * investigating a sign-in problem found them gone, and their `readOnly` props
 * could never be true.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true }),
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getOwnOrgIdpConfig: async () => ({ data: { config: null } }) },
}));
jest.mock('@/components/sso/SsoConnectionFlow', () => ({ SsoConnectionFlow: () => null }));
jest.mock('@/components/settings/SsoDisconnect', () => ({ SsoDisconnect: () => null }));
jest.mock('@/components/settings/SsoGroupMappings', () => ({
  SsoGroupMappings: ({ readOnly }: { readOnly: boolean }) => <div data-testid="mappings" data-read-only={String(readOnly)} />,
}));
jest.mock('@/components/settings/ScimProvisioning', () => ({
  ScimProvisioning: ({ readOnly }: { readOnly: boolean }) => <div data-testid="scim" data-read-only={String(readOnly)} />,
}));

import OrgSsoSettingsPage from '../pages/dashboard/settings/sso';

const user = (permissions: string[]) => ({ id: 'u1', organizationId: 'org-1', permissions });

describe('Settings → SSO page: read-only session', () => {
  beforeEach(() => {
    mockAuthGuard({
      user: user(['org_idp:write', 'roles:manage', 'service_accounts:manage']),
      isReadOnly: true,
      can: () => false,
    });
  });

  it('shows the mapping and SCIM cards disabled rather than hiding them', async () => {
    render(<OrgSsoSettingsPage />);
    expect(await screen.findByTestId('mappings')).toHaveAttribute('data-read-only', 'true');
    expect(screen.getByTestId('scim')).toHaveAttribute('data-read-only', 'true');
  });

  it('still hides them from a caller without the permission', async () => {
    mockAuthGuard({ user: user(['org_idp:write']), isReadOnly: false, can: () => false });
    render(<OrgSsoSettingsPage />);
    await screen.findByText(/each save asks/);
    expect(screen.queryByTestId('mappings')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scim')).not.toBeInTheDocument();
  });
});
