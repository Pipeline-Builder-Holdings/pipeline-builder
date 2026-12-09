// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The fleet quota editor's sidebar + tier picker:
 *  - re-selecting the org already open with unsaved edits is not a switch, so
 *    it must not offer a "Discard and switch" that then discards nothing;
 *  - the org filter has an accessible name, and the selected tier card says
 *    it is the selected one (not only by its blue ring);
 *  - on a phone the sidebar stacks above the quotas — a fixed 16rem column
 *    beside them left a 390px screen ~130px for every quota card.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import QuotasPage from '../src/components/quotas/QuotasTab';

const authGuard = {
  isReady: true,
  isSuperAdmin: true,
  isAdmin: true,
  // A superadmin holds every permission, which is what the real hook reports —
  // and the page's FLEET view (the org sidebar this test switches between) now
  // rides `orgs:read` rather than the `isSuperAdmin` flag. With `() => false`
  // the page rendered a superadmin the tenant view of their own org, so the
  // other org never appeared and the race this test exists for was unreachable.
  can: () => true,
  user: { id: 'u1', organizationId: 'org-a', organizationName: 'Alpha', role: 'owner' },
};
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule(() => authGuard));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ organizations: [{ id: 'org-a', name: 'Alpha' }, { id: 'org-b', name: 'Beta' }] })));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>() })));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());

// Deferred quota fetches, keyed by orgId, so the test controls resolution order.
type Deferred = { promise: Promise<unknown>; resolve: (v: unknown) => void; reject: (e: Error) => void };
const deferreds: Record<string, Deferred> = {};
function getDeferred(orgId: string): Deferred {
  if (!deferreds[orgId]) {
    let resolve!: (v: unknown) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<unknown>((r, j) => { resolve = r; reject = j; });
    deferreds[orgId] = { promise, resolve, reject };
  }
  return deferreds[orgId];
}
const mkQuota = (orgId: string, name: string, slug: string) => ({
  data: {
    quota: {
      orgId, name, slug, tier: 'developer',
      quotas: {
        plugins: { limit: 10, used: 1, remaining: 9, unlimited: false, resetAt: '' },
        pipelines: { limit: 10, used: 1, remaining: 9, unlimited: false, resetAt: '' },
        cpuCredits: { limit: 100, used: 1, remaining: 99, unlimited: false, resetAt: '' },
        apiCalls: { limit: 100, used: 1, remaining: 99, unlimited: false, resetAt: '' },
        automationCalls: { limit: 5000, used: 1, remaining: 4999, unlimited: false, resetAt: '' },
        aiCalls: { limit: 100, used: 1, remaining: 99, unlimited: false, resetAt: '' },
        // The server fills every QuotaType, so a fixture omitting one tests a
        // response shape that never arrives.
        storageBytes: { limit: 2 * 1024 ** 3, used: 1024 ** 3, remaining: 1024 ** 3, unlimited: false, resetAt: '' },
      },
    },
  },
});

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listOrganizations: jest.fn<AnyFn>().mockResolvedValue({
      data: { organizations: [{ id: 'org-a', name: 'Alpha' }, { id: 'org-b', name: 'Beta' }] },
    }),
    getAtRiskQuotas: jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { atRisk: [] } }),
    getOrgAtRisk: jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { atRisk: [] } }),
    getOrgQuotas: (orgId: string) => getDeferred(orgId).promise,
    getOwnQuotas: jest.fn<AnyFn>(),
    updateOrgQuotas: () => getDeferred('save').promise,
    getAllOrgQuotas: jest.fn<AnyFn>(),
  },
}));

beforeEach(() => {
  for (const k of Object.keys(deferreds)) delete deferreds[k];
});

async function renderAlpha() {
  render(<QuotasPage />);
  await act(async () => { getDeferred('org-a').resolve(mkQuota('org-a', 'Alpha', 'alpha-slug')); });
  await waitFor(() => expect(screen.getByText('alpha-slug')).toBeInTheDocument());
}

describe('QuotasPage — re-selecting the open org with unsaved edits', () => {
  it('keeps the edits without a discard prompt', async () => {
    await renderAlpha();
    fireEvent.click(screen.getByRole('button', { name: /^Team/ }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));

    expect(screen.queryByRole('button', { name: 'Discard and switch' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });
});

describe('QuotasPage — sidebar and tier picker semantics', () => {
  it('names the org filter and marks the selected tier as pressed', async () => {
    await renderAlpha();
    expect(screen.getByRole('textbox', { name: 'Filter organizations' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Developer/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Team/ })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('QuotasPage — phone layout', () => {
  it('stacks the org sidebar above the quotas below md instead of a fixed 16rem column', async () => {
    await renderAlpha();
    const sidebar = screen.getByRole('textbox', { name: 'Filter organizations' }).closest('aside');
    expect(sidebar).not.toBeNull();
    const classes = sidebar!.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(['w-full', 'md:w-64']));
    expect(classes).not.toContain('w-64');
    expect(sidebar!.parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex-col', 'md:flex-row']));
  });
});

