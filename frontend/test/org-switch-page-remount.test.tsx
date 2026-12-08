// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An in-place org switch remounts the page (the app shell keys it on the
 * identity, pages/_app.tsx `AnimatedPageShell`): a page's reads run again for
 * the new org, and work it started for the old one — a deploy tracker's poll —
 * is aborted rather than left reading org A's request under org B's token.
 * The session's first load is not a switch and remounts nothing.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';

let mockUser: { id: string; organizationId: string } | null = null;
jest.mock('@/hooks/useAuth', () => ({
  __esModule: true,
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({ user: mockUser }),
}));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, FeaturesProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
jest.mock('@/components/auth/IdleSessionGuard', () => ({ __esModule: true, IdleSessionGuard: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ pathname: '/dashboard/pipelines/[id]', asPath: '/dashboard/pipelines/p1', query: {}, push: jest.fn<AnyFn>(), events: { on: jest.fn<AnyFn>(), off: jest.fn<AnyFn>() } })));
jest.mock('@/lib/api/session-client', () => ({ __esModule: true, default: { sendClientTelemetry: () => undefined } }));
jest.mock('@/lib/error-reporter', () => ({ initClientErrorReporting: () => undefined }));
jest.mock('@/lib/telemetry/web-vitals', () => ({ initWebVitals: () => undefined, reportBoundaryError: () => undefined }));
jest.mock('@/styles/globals.css', () => ({}), { virtual: true });

import App from '../pages/_app';

const reads: string[] = [];
const aborted: string[] = [];

/** A page that reads on mount and follows a deploy until it unmounts. */
function Page() {
  useEffect(() => {
    const org = mockUser?.organizationId ?? 'none';
    reads.push(org);
    const c = new AbortController();
    c.signal.addEventListener('abort', () => aborted.push(org));
    return () => c.abort();
  }, []);
  return <p>page</p>;
}

it('remounts the page on an org switch (reads again, aborts the old org\'s polling), not on the first session load', () => {
  const props = { Component: Page, pageProps: {}, router: {} } as unknown as Parameters<typeof App>[0];
  const view = render(<App {...props} />);
  // The session arrives: not a switch.
  mockUser = { id: 'u1', organizationId: 'org-a' };
  view.rerender(<App {...props} />);
  expect(reads).toEqual(['none']);
  expect(aborted).toEqual([]);
  // Switch to org B.
  mockUser = { id: 'u1', organizationId: 'org-b' };
  act(() => { view.rerender(<App {...props} />); });
  expect(reads).toEqual(['none', 'org-b']);
  expect(aborted).toEqual(['none']);
});
