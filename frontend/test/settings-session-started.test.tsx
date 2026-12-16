// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Profile: "Current session started …" is the SIGN-IN time, the
 * access token's `auth_time`. It read `iat`, which every silent refresh resets,
 * so an hours-old session claimed to have started minutes ago.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/settings/PersonalDataExport', () => ({ PersonalDataExport: () => null }));
jest.mock('@/components/ui/RelativeTime', () => ({
  RelativeTime: ({ value }: { value: number }) => <span data-testid="session-started">{String(value)}</span>,
}));

let token: string | null = null;
jest.mock('@/lib/api', () => ({ __esModule: true, default: { getAccessToken: () => token } }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: {}, pathname: '/dashboard/settings', replace: jest.fn(), push: jest.fn(),
})));

import SettingsPage from '../pages/dashboard/settings';

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: 'none' })}.${b64url(payload)}.sig`;

beforeEach(() => {
  mockAuthGuard({
    user: { id: 'u1', organizationId: 'org-1', username: 'alice', email: 'alice@acme.com', isEmailVerified: true, permissions: [] },
    can: () => false,
  });
});

describe('Settings → Profile: session started', () => {
  it('shows the sign-in time (auth_time), not the last refresh (iat)', async () => {
    token = jwt({ iat: 2_000_000, auth_time: 1_000_000 });
    render(<SettingsPage />);
    expect((await screen.findByTestId('session-started')).textContent).toBe(String(1_000_000 * 1000));
  });

  it('shows nothing when the token carries no auth_time', async () => {
    token = jwt({ iat: 2_000_000 });
    render(<SettingsPage />);
    await screen.findByLabelText('Username');
    expect(screen.queryByTestId('session-started')).not.toBeInTheDocument();
  });
});
