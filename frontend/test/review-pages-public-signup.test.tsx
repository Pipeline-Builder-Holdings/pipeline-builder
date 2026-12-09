// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The two sign-up surfaces — `/auth/register` and `/invite/accept`.
 *
 *  - Social sign-up from `/auth/register` carries the remembered return path into the
 *    OAuth intent, as the sign-in card does. Starting it with the default `/dashboard`
 *    made the callback's `takeReturnPath('/dashboard')` win over (and consume) the
 *    remembered path, so a visitor who signed up from a guarded deep link — a CLI
 *    device approval — landed on the dashboard and the approval never happened.
 *  - Both forms accept the platform's minimum username length (registerSchema: 2),
 *    rather than refusing a 2-character name the server would take.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RegisterPage from '../pages/auth/register';
import AcceptInvitePage from '../pages/invite/accept';
import { rememberReturnPath } from '@/lib/return-to';

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: { token: 'tok-1' }, asPath: '/invite/accept?token=tok-1', push: jest.fn(),
})));
jest.mock('next/head', () => require('./helpers/pageMocks').headModule());

const mockRegister = jest.fn<AnyFn>();
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({
  user: null, isInitialized: true, isSubmitting: false, register: mockRegister,
  refreshUser: () => Promise.resolve(undefined),
})));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, useFeatures: () => ({ isEnabled: () => false }) }));
jest.mock('@/hooks/usePlans', () => ({ __esModule: true, usePlans: () => ({ plans: [] }) }));

const mockStartOAuthLogin = jest.fn<AnyFn>();
jest.mock('@/lib/oauth-intent', () => ({
  ...(jest.requireActual('@/lib/oauth-intent') as Record<string, unknown>),
  __esModule: true,
  startOAuthLogin: (...a: unknown[]) => mockStartOAuthLogin(...(a as [])),
}));

jest.mock('@/lib/api', () => {
  const api = {
    listOAuthProviders: () => Promise.resolve({ data: { providers: ['google'] } }),
    getInvitationByToken: () => Promise.resolve({
      success: true,
      data: {
        invitation: {
          email: 'new@example.com', role: 'member', status: 'pending', expiresAt: '2026-12-31T00:00:00Z',
          isValid: true, canAcceptViaEmail: true, acceptProviders: [],
        },
      },
    }),
  };
  return { __esModule: true, default: api };
});

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  mockRegister.mockResolvedValue(undefined);
  mockStartOAuthLogin.mockReturnValue(new Promise(() => undefined));
});

it('social sign-up keeps the remembered return path', async () => {
  rememberReturnPath('/auth/device?user_code=BCDF-GHJK');
  await act(async () => { render(<RegisterPage />); });
  fireEvent.click(await screen.findByRole('button', { name: /sign up with google/i }));
  await waitFor(() => expect(mockStartOAuthLogin).toHaveBeenCalled());
  expect(mockStartOAuthLogin).toHaveBeenCalledWith('google', '/auth/device?user_code=BCDF-GHJK');
});

it('registration accepts a 2-character username, the platform minimum', async () => {
  await act(async () => { render(<RegisterPage />); });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ab' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rdPassw0rd' } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Passw0rdPassw0rd' } });
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
  await waitFor(() => expect(mockRegister).toHaveBeenCalledWith('ab', 'new@example.com', 'Passw0rdPassw0rd', undefined, undefined));
});

it('registration still refuses a 1-character username', async () => {
  await act(async () => { render(<RegisterPage />); });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'a' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rdPassw0rd' } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Passw0rdPassw0rd' } });
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
  expect(await screen.findByText('Username must be at least 2 characters')).toBeTruthy();
  expect(mockRegister).not.toHaveBeenCalled();
});

it('invite register-and-accept accepts a 2-character username', async () => {
  render(<AcceptInvitePage />);
  fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'ab' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rdPassw0rd' } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Passw0rdPassw0rd' } });
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
  await waitFor(() => expect(mockRegister).toHaveBeenCalledWith(
    'ab', 'new@example.com', 'Passw0rdPassw0rd', undefined, undefined, { redirect: false, invitationToken: 'tok-1' },
  ));
});
