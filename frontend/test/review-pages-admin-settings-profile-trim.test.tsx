// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Profile: a padded username is sent trimmed, and padding alone is
 * not a change. (The email field is `type="email"`, whose value the browser
 * already strips.)
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/settings/PersonalDataExport', () => ({ PersonalDataExport: () => null }));
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, title }: { onConfirmed: (t: string) => void; title?: string }) => (
    <button type="button" onClick={() => onConfirmed('step-up-token')}>{`Confirm: ${title ?? ''}`}</button>
  ),
}));

const updateProfile = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAccessToken: () => null,
    updateProfile: (...a: unknown[]) => updateProfile(...a),
  },
}));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: {}, pathname: '/dashboard/settings', replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>(),
})));

import SettingsPage from '../pages/dashboard/settings';

beforeEach(() => {
  jest.clearAllMocks();
  updateProfile.mockResolvedValue({ success: true, data: { user: {} } });
  mockAuthGuard({
    user: { id: 'u1', organizationId: 'org-1', username: 'alice', email: 'alice@acme.com', isEmailVerified: true, permissions: [] },
    can: () => false,
  });
});

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('Settings → Profile: whitespace', () => {
  it('sends a padded username trimmed', async () => {
    render(<SettingsPage />);
    await screen.findByLabelText('Username');
    fireEvent.change(field('Username'), { target: { value: '  alice2 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ username: 'alice2' }, undefined));
  });

  it('a padded copy of the current username is no change', async () => {
    render(<SettingsPage />);
    await screen.findByLabelText('Username');
    fireEvent.change(field('Username'), { target: { value: ' alice ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('No changes to save')).toBeInTheDocument();
    expect(updateProfile).not.toHaveBeenCalled();
  });
});
