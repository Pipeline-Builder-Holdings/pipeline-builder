// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Storage is the one quota a tenant can act on by cleaning up, so when it is
 * the pressured (or refused) quota, the near-quota banner and the 429 notice
 * link to the Storage & cleanup overview — and only then.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen } from '@testing-library/react';
import { QuotaBanner, QuotaExceededNotice } from '../src/components/ui/QuotaBanner';

jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'me', organizationId: 'org-1' } })));

const getOwnQuotas = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOwnQuotas: (...a: unknown[]) => getOwnQuotas(...a),
    getPreferences: () => Promise.resolve({ success: true, data: { preferences: {} } }),
  },
}));

const GB = 1024 ** 3;
const quota = (quotas: Record<string, { used: number; limit: number }>) => ({
  success: true,
  data: {
    quota: {
      orgId: 'org-1', name: 'Acme', slug: 'acme',
      quotas: Object.fromEntries(Object.entries(quotas).map(([k, v]) => [k, { ...v, unlimited: false, remaining: Math.max(0, v.limit - v.used), resetAt: '2026-10-01T00:00:00Z' }])),
    },
  },
});

beforeEach(() => {
  window.sessionStorage.clear();
  jest.clearAllMocks();
});

describe('QuotaBanner', () => {
  it('links to the Storage & cleanup overview when storage is the pressured quota', async () => {
    getOwnQuotas.mockResolvedValue(quota({ storageBytes: { used: 9.5 * GB, limit: 10 * GB }, apiCalls: { used: 10, limit: 100 } }));
    render(<QuotaBanner />);
    expect(await screen.findByRole('link', { name: 'Free up storage' })).toHaveAttribute('href', '/dashboard/usage?tab=storage');
  });

  it('offers no cleanup link for a quota cleaning up cannot lower', async () => {
    getOwnQuotas.mockResolvedValue(quota({ apiCalls: { used: 95, limit: 100 } }));
    render(<QuotaBanner />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('link', { name: 'Free up storage' })).not.toBeInTheDocument();
  });
});

describe('QuotaExceededNotice', () => {
  it('links to the overview when the refused quota is storage', () => {
    render(<QuotaExceededNotice />);
    act(() => {
      window.dispatchEvent(new CustomEvent('quota-exceeded', { detail: { message: 'm', quotaType: 'storageBytes', limit: 10, used: 10 } }));
    });
    expect(screen.getByRole('link', { name: 'Free up storage' })).toHaveAttribute('href', '/dashboard/usage?tab=storage');
  });

  it('does not for another quota', () => {
    render(<QuotaExceededNotice />);
    act(() => {
      window.dispatchEvent(new CustomEvent('quota-exceeded', { detail: { message: 'm', quotaType: 'apiCalls', limit: 10, used: 10 } }));
    });
    expect(screen.queryByRole('link', { name: 'Free up storage' })).not.toBeInTheDocument();
  });
});
