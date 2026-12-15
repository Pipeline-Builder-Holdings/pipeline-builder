// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Email alert destinations are confirmed before they receive alerts, and
 * webhook destinations are signed:
 *  - the list says when an address is still pending (or its link expired) and
 *    offers "Resend confirmation";
 *  - a webhook's signing secret is shown ONCE after a rotate;
 *  - `/alerts/confirm` POSTs the token only on the button, with no credentials.
 */

import { it, expect, jest, beforeEach, afterEach, describe } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
let routerQuery: Record<string, string> = {};
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));
jest.mock('@/components/RecentlyDeletedPanel', () => ({ __esModule: true, RecentlyDeletedPanel: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: routerQuery, asPath: '/', pathname: '/', push: jest.fn(), replace: jest.fn() })));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: null, isAuthenticated: false, isInitialized: true })));
jest.mock('@/hooks/useDarkMode', () => ({ __esModule: true, useDarkMode: () => ({ isDark: false, toggle: () => undefined }) }));

const listAlertDestinations = jest.fn<AnyFn>();
const resend = jest.fn<AnyFn>();
const rotate = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listAlertDestinations: (...a: unknown[]) => listAlertDestinations(...a),
    resendAlertDestinationVerification: (...a: unknown[]) => resend(...a),
    rotateAlertDestinationSigningSecret: (...a: unknown[]) => rotate(...a),
  },
}));

import AlertDestinationsPage from '../pages/dashboard/observability/alert-destinations';
import ConfirmAlertAddressPage from '../pages/alerts/confirm';

const row = (over: Record<string, unknown>) => ({
  id: 'd1', orgId: 'org-a', createdBy: 'u', createdAt: '', updatedBy: 'u', updatedAt: '',
  channel: 'email', target: '••••@acme.test', hasTarget: true, label: 'On-call', minSeverity: 'warning', enabled: true,
  delivery: null, verification: 'pending', hasSigningSecret: false, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  routerQuery = {};
  mockAuthGuard({ can: (p: string) => p === 'observability:write' });
});

describe('alert destinations list', () => {
  it('marks an unconfirmed address and resends its link', async () => {
    listAlertDestinations.mockResolvedValue({ success: true, data: { destinations: [row({})] } });
    resend.mockResolvedValue({ success: true, data: { verificationEmail: 'sent' } });
    render(<AlertDestinationsPage />);
    const cell = (await screen.findByText('Pending confirmation')).closest('tr')!;
    fireEvent.click(within(cell as HTMLElement).getByRole('button', { name: /resend confirmation/i }));
    expect(resend).toHaveBeenCalledWith('d1');
    await screen.findByText('Pending confirmation');
    expect(toast.success).toHaveBeenCalledWith('Confirmation link sent');
  });

  it('says when the link expired', async () => {
    listAlertDestinations.mockResolvedValue({ success: true, data: { destinations: [row({ verification: 'expired' })] } });
    render(<AlertDestinationsPage />);
    expect(await screen.findByText('Confirmation link expired')).toBeInTheDocument();
  });

  it('shows a rotated webhook signing secret once', async () => {
    listAlertDestinations.mockResolvedValue({ success: true, data: { destinations: [row({ channel: 'webhook', verification: null, hasSigningSecret: true, label: 'Hook' })] } });
    const secret = `whsec_${'s'.repeat(43)}`;
    rotate.mockResolvedValue({ success: true, data: { signingSecret: secret } });
    render(<AlertDestinationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /rotate secret/i }));
    expect(await screen.findByText(secret)).toBeInTheDocument();
    expect(rotate).toHaveBeenCalledWith('d1');
  });
});

describe('/alerts/confirm', () => {
  const fetchMock = jest.fn<AnyFn>();
  const realFetch = global.fetch;
  const reply = (status: number, body: Record<string, unknown>) => ({
    ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body,
  });
  beforeEach(() => { global.fetch = fetchMock as unknown as typeof fetch; fetchMock.mockReset(); });
  afterEach(() => { global.fetch = realFetch; });

  it('does not POST on load; confirms only on the button, without credentials', async () => {
    routerQuery = { token: 'tok-1' };
    fetchMock.mockResolvedValue(reply(200, { success: true, data: { verified: true } }));
    render(<ConfirmAlertAddressPage />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm address/i }));
    expect(await screen.findByTestId('confirm-done')).toBeInTheDocument();
    const [url, init] = at(fetchMock.mock.calls as Array<[string, RequestInit]>, 0);
    expect(url).toBe('/api/observability/alert-destinations/verify');
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(String(init.body))).toEqual({ token: 'tok-1' });
  });

  it('explains a used or expired link', async () => {
    routerQuery = { token: 'old' };
    fetchMock.mockResolvedValue(reply(400, { success: false, code: 'VALIDATION_ERROR', message: 'invalid' }));
    render(<ConfirmAlertAddressPage />);
    fireEvent.click(screen.getByRole('button', { name: /confirm address/i }));
    expect(await screen.findByTestId('confirm-error')).toHaveTextContent(/more than 24 hours old/);
  });
});
