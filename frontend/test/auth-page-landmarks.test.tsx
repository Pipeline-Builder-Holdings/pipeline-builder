// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every signed-out flow page exposes a `<main>` landmark and exactly one
 * level-1 heading. These are the pages people land on from an email link or an
 * identity provider's redirect; without them a screen-reader user arrives with
 * no main region and nothing to jump to (WCAG 1.3.1, 2.4.1, 2.4.6).
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { ComponentType } from 'react';
import { render, screen } from '@testing-library/react';

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: {}, asPath: '/', pathname: '/',
})));
jest.mock('next/head', () => require('./helpers/pageMocks').headModule());
jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({
  user: null, isAuthenticated: false, isInitialized: true, isLoading: false, isSubmitting: false, isReadOnly: false,
  register: jest.fn(), refreshUser: () => Promise.resolve(undefined),
})));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, useFeatures: () => ({ isEnabled: () => false }) }));
jest.mock('@/hooks/usePlans', () => ({ __esModule: true, usePlans: () => ({ plans: [] }) }));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

import DevicePage from '../pages/auth/device';
import VerifyEmailPage from '../pages/auth/verify-email';
import OAuthCallbackPage from '../pages/auth/callback/[provider]';
import SamlPage from '../pages/auth/sso/[orgId]/saml';
import SsoCallbackPage from '../pages/auth/sso/[orgId]/callback';
import RegisterPage from '../pages/auth/register';
import ResetPasswordPage from '../pages/auth/reset-password';
import ForgotPasswordPage from '../pages/auth/forgot-password';
import AcceptInvitePage from '../pages/invite/accept';
import MarketplaceRegisterPage from '../pages/marketplace/register';

const PAGES: [string, ComponentType<Record<string, unknown>>, Record<string, unknown>?][] = [
  ['/auth/device', DevicePage],
  ['/auth/verify-email', VerifyEmailPage],
  ['/auth/callback/[provider]', OAuthCallbackPage],
  ['/auth/sso/[orgId]/saml', SamlPage],
  ['/auth/sso/[orgId]/callback', SsoCallbackPage],
  ['/auth/register', RegisterPage],
  ['/auth/reset-password', ResetPasswordPage],
  ['/auth/forgot-password', ForgotPasswordPage],
  ['/invite/accept', AcceptInvitePage],
  ['/marketplace/register', MarketplaceRegisterPage as unknown as ComponentType<Record<string, unknown>>, { outcome: { state: 'error', message: 'No token.' } }],
];

describe('auth flow pages have a main landmark and one h1', () => {
  it.each(PAGES)('%s', async (_path, Page, props = {}) => {
    render(<Page {...props} />);
    expect(await screen.findByRole('main')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});
