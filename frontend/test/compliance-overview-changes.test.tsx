// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Overview's "Recent changes" feed: a failed read shows an error with
 * Retry, and Retry actually reads again (it used to reset state that was
 * already in place, so the effect never re-ran and the spinner stayed forever).
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';
import { ComplianceOverview } from '../src/components/compliance/ComplianceOverview';

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: { activity: 'changes' }, pathname: '/', replace: jest.fn<AnyFn>() })));

const changesRead = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getComplianceAuditLog: (params?: { result?: string; limit?: number; offset?: number }) => {
      if (params?.result) return Promise.resolve({ success: true, data: { entries: [], pagination: { total: 0 } } });
      // The check log pages with an offset; the changes feed asks for 10, unpaged.
      if (params?.limit === 10 && params.offset === undefined) return changesRead();
      return Promise.resolve({ success: true, data: { entries: [], pagination: { limit: 25, offset: 0, total: 0 } } });
    },
    getEnforcedRules: () => Promise.resolve({ success: true, data: { rules: [], total: 0 } }),
  },
}));

it('Retry on a failed "Recent changes" read reads it again', async () => {
  changesRead
    .mockRejectedValueOnce(new Error('audit unavailable'))
    .mockResolvedValue({ success: true, data: { entries: [] } });
  render(<ComplianceOverview onGoToRules={() => {}} />);
  expect(await screen.findByText(/audit unavailable/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No compliance changes recorded yet')).toBeInTheDocument();
  expect(changesRead).toHaveBeenCalledTimes(2);
});
