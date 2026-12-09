// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Dismissing the quota banner answers the notice that was showing, not every
 * notice for the rest of the period: once usage passes the limit (requests are
 * being rejected) the banner comes back, dismissed approach-warning or not.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QuotaBanner } from '../src/components/ui/QuotaBanner';

jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'me', organizationId: 'org-1' } })));

const getOwnQuotas = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOwnQuotas: (...a: unknown[]) => getOwnQuotas(...a),
    getPreferences: () => Promise.resolve({ success: true, data: { preferences: {} } }),
  },
}));

/** An org using `used` of 100 API calls, all in one period. */
function quotaAt(used: number) {
  return {
    success: true,
    data: {
      quota: {
        orgId: 'org-1', name: 'Acme', slug: 'acme',
        quotas: { apiCalls: { used, limit: 100, unlimited: false, remaining: Math.max(0, 100 - used), resetAt: '2026-10-01T00:00:00Z' } },
      },
    },
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  jest.clearAllMocks();
});

describe('QuotaBanner dismissal', () => {
  it('shows an exceeded limit again after the approaching-limit notice was dismissed', async () => {
    jest.useFakeTimers();
    try {
      getOwnQuotas.mockResolvedValue(quotaAt(95));
      render(<QuotaBanner />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByRole('alert')).toHaveTextContent(/95%/);

      fireEvent.click(screen.getByRole('button', { name: /dismiss quota notice/i }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      // Same period, now over the limit.
      getOwnQuotas.mockResolvedValue(quotaAt(120));
      await act(async () => { jest.advanceTimersByTime(60_000); await Promise.resolve(); });
      expect(screen.getByRole('alert')).toHaveTextContent(/quota exceeded/i);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the same notice dismissed across polls', async () => {
    jest.useFakeTimers();
    try {
      getOwnQuotas.mockResolvedValue(quotaAt(95));
      render(<QuotaBanner />);
      await act(async () => { await Promise.resolve(); });
      fireEvent.click(screen.getByRole('button', { name: /dismiss quota notice/i }));

      getOwnQuotas.mockResolvedValue(quotaAt(96));
      await act(async () => { jest.advanceTimersByTime(60_000); await Promise.resolve(); });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});
