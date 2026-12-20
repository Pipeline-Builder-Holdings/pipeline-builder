// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Where an org switch lands in the REAL app shell, which remounts the page — the
 * switcher included — in the same commit that delivers the new identity. The
 * landing (the toast, and leaving a page the new org's Roles refuse) must come
 * from the click that started the switch, not from an effect of a component
 * that commit has already unmounted.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createContext, useContext, useState, type ReactNode } from 'react';

interface TestUser { id: string; organizationId: string; permissions: string[] }
const OWN: TestUser = { id: 'u1', organizationId: 'own', permissions: ['pipelines:read'] };
/** What the profile refresh after the switch answers: null when it fails. */
let nextUser: TestUser | null = null;
const ORGS = [
  { id: 'own', name: 'Own Org', role: 'owner', childOrgCount: 0, roleNames: [] },
  { id: 'acme', name: 'Acme', role: 'member', childOrgCount: 0, roleNames: [] },
];
const mockAuthContext = createContext<unknown>(null);
function MockAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<TestUser>(OWN);
  const switchOrganization = async () => {
    await Promise.resolve();
    if (nextUser) setUser(nextUser);
    await Promise.resolve();
    return nextUser;
  };
  return <mockAuthContext.Provider value={{ user, organizations: ORGS, switchOrganization }}>{children}</mockAuthContext.Provider>;
}
jest.mock('@/hooks/useAuth', () => ({
  __esModule: true,
  AuthProvider: (props: { children: ReactNode }) => <MockAuthProvider {...props} />,
  useAuth: () => useContext(mockAuthContext),
}));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, FeaturesProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
jest.mock('@/components/auth/IdleSessionGuard', () => ({ __esModule: true, IdleSessionGuard: () => null }));
const router = { pathname: '/dashboard/pipelines', asPath: '/dashboard/pipelines', query: {}, replace: jest.fn<AnyFn>(), events: { on: jest.fn<AnyFn>(), off: jest.fn<AnyFn>() } };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => router));
jest.mock('@/lib/api/session-client', () => ({ __esModule: true, default: { sendClientTelemetry: () => undefined } }));
jest.mock('@/lib/error-reporter', () => ({ initClientErrorReporting: () => undefined }));
jest.mock('@/lib/telemetry/web-vitals', () => ({ initWebVitals: () => undefined, reportBoundaryError: () => undefined }));
jest.mock('@/hooks/useBillingEnabled', () => ({ __esModule: true, useBillingEnabledState: () => true }));
jest.mock('@/styles/globals.css', () => ({}), { virtual: true });

import App from '../pages/_app';
import { OrgSwitcher } from '../src/components/ui/OrgSwitcher';

/** A gated page: its layout (and the switcher in it) goes once the org refuses it. */
function Page() {
  const { user } = useContext(mockAuthContext) as { user: TestUser };
  return user.permissions.includes('pipelines:read') ? <OrgSwitcher /> : <p>no access</p>;
}

async function switchToAcme() {
  const props = { Component: Page, pageProps: {}, router: {} } as unknown as Parameters<typeof App>[0];
  render(<App {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch organization' }));
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /acme/i })); });
}

beforeEach(() => { jest.clearAllMocks(); });

describe('an org switch, inside the app shell', () => {
  it('says so and stays on a page the new org allows', async () => {
    nextUser = { ...OWN, organizationId: 'acme' };
    await switchToAcme();
    expect(await screen.findByText('Switched to Acme')).toBeInTheDocument();
    expect(router.replace).toHaveBeenCalledWith('/dashboard/pipelines');
  });

  it('leaves a page the new org refuses for the dashboard', async () => {
    nextUser = { ...OWN, organizationId: 'acme', permissions: [] };
    await switchToAcme();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'));
    expect(screen.getByText(/isn't available there/)).toBeInTheDocument();
  });

  it('can be tried again when the new profile could not be read', async () => {
    nextUser = null;
    await switchToAcme();
    expect(router.replace).not.toHaveBeenCalled();
    if (!screen.queryByRole('menuitem', { name: /acme/i })) {
      fireEvent.click(screen.getByRole('button', { name: 'Switch organization' }));
    }
    expect(screen.getByRole('menuitem', { name: /acme/i })).toBeEnabled();
  });
});
