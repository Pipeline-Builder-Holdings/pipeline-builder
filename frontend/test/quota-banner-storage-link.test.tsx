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

// A stock quota (storage, dashboards, rules…) holds what exists now: nothing
// about it resets, so a notice must not promise that waiting helps.
describe('a quota with no period', () => {
  it('near its limit, names no period', async () => {
    const res = quota({ storageBytes: { used: 8 * GB, limit: 10 * GB } });
    (res.data.quota.quotas.storageBytes as { periodDays?: number }).periodDays = 3;
    getOwnQuotas.mockResolvedValue(res);
    render(<QuotaBanner />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Registry storage usage at 80% of its limit.');
  });

  it('over its limit, does not promise a reset', async () => {
    getOwnQuotas.mockResolvedValue(quota({ dashboards: { used: 10, limit: 10 } }));
    render(<QuotaBanner />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Dashboards quota exceeded (100%)');
    expect(alert).not.toHaveTextContent(/reset/i);
  });

  it('refused, shows no reset date', () => {
    render(<QuotaExceededNotice />);
    act(() => {
      window.dispatchEvent(new CustomEvent('quota-exceeded', { detail: { message: 'Registry storage quota reached; resets 2026-10-01.', quotaType: 'storageBytes', limit: 10 * GB, used: 10 * GB, resetAt: '2026-10-01T00:00:00Z' } }));
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Registry storage quota reached.');
    expect(alert).toHaveTextContent('(10 GB / 10 GB)');
    expect(alert).not.toHaveTextContent(/resets/i);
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
