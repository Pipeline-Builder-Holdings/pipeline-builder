// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A session for a DIFFERENT person can replace the current one without a
 * sign-out in between: `/auth/register` (and its OAuth buttons) stays open to a
 * signed-in visitor, and a sibling tab's sign-in hands its token to this one.
 * The previous person's cached reads, Ask transcript and profile must not
 * survive into the next person's session.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const mockRouter = { push: jest.fn<AnyFn>(), replace: jest.fn<AnyFn>(), asPath: '/dashboard' };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/lib/attachment-image-cache', () => ({ clearAttachmentImageCache: () => undefined }));
const mockResetTranscript = jest.fn<AnyFn>();
jest.mock('@/components/ask/transcript-store', () => ({ resetTranscriptSession: () => mockResetTranscript() }));

/** An unsigned JWT-shaped token carrying `sub` / `organizationId`. */
function token(sub: string, organizationId = 'o1', extra: Record<string, unknown> = {}): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none' })}.${enc({ sub, organizationId, ...extra })}.sig`;
}

let currentUser = 'u1';
let impersonating = false;
let tokenListener: ((t: string | null) => void) | null = null;
let sessionExpired: (() => void) | null = null;
const mockApi = {
  isAuthenticated: jest.fn<AnyFn>(() => true),
  restoreSession: jest.fn<AnyFn>(async () => true),
  isImpersonating: jest.fn<AnyFn>(() => impersonating),
  getProfile: jest.fn<AnyFn>(async () => ({
    success: true,
    data: { user: { id: currentUser, username: currentUser, email: `${currentUser}@example.com`, role: 'member', organizationId: 'o1' } },
  })),
  getUserOrganizations: jest.fn<AnyFn>(async () => ({ data: { organizations: [] } })),
  setOrganizationId: jest.fn<AnyFn>(),
  onAccessTokenChange: jest.fn<AnyFn>((cb: (t: string | null) => void) => { tokenListener = cb; return () => { tokenListener = null; }; }),
  onOrganizationChange: () => () => undefined,
  onIdentityChange: () => () => undefined,
  onSessionExpired: jest.fn<AnyFn>((cb: () => void) => { sessionExpired = cb; return () => { sessionExpired = null; }; }),
  logout: jest.fn<AnyFn>(async () => undefined),
  // Drops the impersonation token and picks the operator's session back up.
  endImpersonation: jest.fn<AnyFn>(async () => { impersonating = false; currentUser = 'operator'; tokenListener?.(token('operator')); }),
};
jest.mock('@/lib/api/session-client', () => jest.requireMock('@/lib/api'));
jest.mock('@/lib/api', () => ({ __esModule: true, default: mockApi }));

import { AuthProvider, useAuth } from '../src/hooks/useAuth';
import { clearQueryCache, peekQuery, queryFetch } from '../src/lib/query-cache';

async function signedInAs(user: string) {
  currentUser = user;
  const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
  const hook = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(hook.result.current.user?.id).toBe(user));
  // The page load's restored token — the first one this tab sees.
  act(() => { tokenListener?.(token(user)); });
  return hook;
}

describe('useAuth when a different person signs in without signing out', () => {
  beforeEach(() => {
    clearQueryCache();
    impersonating = false;
    mockResetTranscript.mockClear();
    mockApi.getProfile.mockClear();
  });

  it("drops the previous person's cached reads and transcript, and reloads the profile", async () => {
    const { result } = await signedInAs('u1');
    await queryFetch('pipeline-identity', async () => 'org-of-u1');
    expect(peekQuery('pipeline-identity')).toBe('org-of-u1');
    mockResetTranscript.mockClear();

    currentUser = 'u2';
    act(() => { tokenListener?.(token('u2')); });

    expect(peekQuery('pipeline-identity')).toBeUndefined();
    expect(mockResetTranscript).toHaveBeenCalled();
    await waitFor(() => expect(result.current.user?.id).toBe('u2'));
  });

  it('keeps the cache across a refresh or org change of the SAME person', async () => {
    await signedInAs('u1');
    await queryFetch('pipeline-identity', async () => 'org-of-u1');
    mockApi.getProfile.mockClear();

    act(() => { tokenListener?.(token('u1')); });

    expect(peekQuery('pipeline-identity')).toBe('org-of-u1');
    expect(mockApi.getProfile).not.toHaveBeenCalled();
  });

  it('leaves an impersonation start to its own identity-change handler', async () => {
    await signedInAs('u1');
    await queryFetch('pipeline-identity', async () => 'org-of-u1');
    mockApi.getProfile.mockClear();

    impersonating = true;
    act(() => { tokenListener?.(token('target', 'o2', { impersonationReadOnly: true })); });

    expect(peekQuery('pipeline-identity')).toBe('org-of-u1');
    expect(mockApi.getProfile).not.toHaveBeenCalled();
  });

  it('does nothing extra for a sign-in after a sign-out (the sign-out already cleared)', async () => {
    await signedInAs('u1');
    act(() => { tokenListener?.(null); });
    await queryFetch('pipeline-identity', async () => 'org-of-u2');
    mockApi.getProfile.mockClear();

    act(() => { tokenListener?.(token('u2')); });

    expect(peekQuery('pipeline-identity')).toBe('org-of-u2');
  });
});

describe('useAuth when an impersonation token runs out', () => {
  beforeEach(() => {
    impersonating = false;
    mockRouter.push.mockClear();
    mockApi.endImpersonation.mockClear();
  });

  // The impersonation token is not refreshable, so its expiry 401s every
  // request and fires onSessionExpired. The operator's OWN session is intact
  // (its cookie was never touched): they go back to it, as the banner's "Stop"
  // does — not to the sign-in page with "your session expired".
  it("returns the operator to their own session instead of the sign-in page", async () => {
    const { result } = await signedInAs('target');
    impersonating = true;

    await act(async () => { sessionExpired?.(); sessionExpired?.(); });

    expect(mockApi.endImpersonation).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith('/dashboard');
    expect(mockRouter.push).not.toHaveBeenCalledWith('/?expired=1');
    await waitFor(() => expect(result.current.user?.id).toBe('operator'));
  });
});

describe('useAuth when another tab signs out', () => {
  beforeEach(() => {
    impersonating = false;
    mockRouter.push.mockClear();
    sessionStorage.clear();
  });

  // The next person to sign in on THIS tab must not land on the previous
  // person's page; the generic "signed out elsewhere" wording stays.
  it('drops the return path (and any claim of it) for a deliberate sign-out', async () => {
    await signedInAs('u1');
    mockRouter.asPath = '/dashboard/pipelines/p1';
    const { rememberReturnPath, takeReturnPath } = await import('../src/lib/return-to');
    rememberReturnPath('/dashboard/audit');
    takeReturnPath(); // a claim held in memory

    await act(async () => { (sessionExpired as ((r?: unknown, d?: unknown) => void) | null)?.(undefined, { deliberate: true }); });

    expect(mockRouter.push).toHaveBeenCalledWith('/?expired=1');
    expect(sessionStorage.getItem('pb.postSignIn')).toBeNull();
    expect(takeReturnPath()).toBe('/dashboard');
  });

  it('still remembers the page when the session really expired', async () => {
    await signedInAs('u1');
    mockRouter.asPath = '/dashboard/pipelines/p1';

    await act(async () => { sessionExpired?.(); });

    expect(mockRouter.push).toHaveBeenCalledWith('/?expired=1');
    expect(sessionStorage.getItem('pb.postSignIn')).toBe('/dashboard/pipelines/p1');
  });
});
