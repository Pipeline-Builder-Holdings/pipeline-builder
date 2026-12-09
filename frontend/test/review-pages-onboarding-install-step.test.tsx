// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * After "Continue" the wizard shows the CLI install step. The person then leaves
 * for a terminal; coming back refreshes the profile (visibilitychange), which now
 * says `needsOnboarding: false`. The install step must stay put rather than be
 * swapped for the "Join an organization" view.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

let user: Record<string, unknown> = { id: 'u1', organizationId: 'o1', organizationName: 'Personal', needsOnboarding: true };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>(), query: {}, pathname: '/dashboard/onboarding', isReady: true })));
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule(() => ({ user, isReady: true, refreshUser: jest.fn<AnyFn>() })));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ markOnboardingComplete: jest.fn<AnyFn>() })));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, useFeatures: () => ({ isEnabled: () => false, isLoaded: true }) }));
jest.mock('@/hooks/usePlans', () => ({ __esModule: true, usePlans: () => ({ plans: [], loading: false }) }));
jest.mock('@/components/onboarding/OrgSetupStep', () => ({ __esModule: true, OrgSetupStep: () => <div>install-step</div> }));

const completeOnboarding = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getDomainOrgs: () => Promise.resolve({ success: true, data: { orgs: [] } }),
    completeOnboarding: (...a: unknown[]) => completeOnboarding(...a),
  },
}));

import OnboardingPage from '../pages/dashboard/onboarding';

describe('onboarding — the install step survives a profile refresh', () => {
  it('keeps showing the install step once the profile says onboarding is done', async () => {
    completeOnboarding.mockResolvedValue({ success: true, data: {} });
    const { rerender } = render(<OnboardingPage />);
    const submit = await screen.findByRole('button', { name: /continue to dashboard/i });
    await screen.findByDisplayValue('Personal');
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByText('install-step')).toBeInTheDocument();

    user = { ...user, needsOnboarding: false };
    rerender(<OnboardingPage />);
    expect(screen.getByText('install-step')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /join an organization/i })).not.toBeInTheDocument();
  });
});
