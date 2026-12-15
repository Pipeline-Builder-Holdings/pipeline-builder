// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Executions date range is an inclusive pair of the viewer's LOCAL days.
 * Sent as bare `YYYY-MM-DD` with no zone, the API read "To 2026-09-21" as UTC
 * midnight starting that day: the To day was excluded (From = To counted
 * nothing at all) and From shifted by the viewer's UTC offset.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { localDayEndIso, localDayStartIso } from '@/lib/local-day';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
jest.mock('@/components/reports/IngestFreshness', () => ({ IngestFreshness: () => null }));
jest.mock('@/components/reports/useReportData', () => ({ useIngestHealth: () => ({ data: null, loading: false, error: null }) }));
jest.mock('@/hooks/useExecutionStatusStream', () => ({ useExecutionStatusStream: () => ({ connected: false }) }));
jest.mock('@/components/reports/ReportHelpers', () => ({
  DateRangePicker: ({ from, to, onFromChange, onToChange }: { from: string; to: string; onFromChange: (v: string) => void; onToChange: (v: string) => void }) => (
    <>
      <input aria-label="From date" value={from} onChange={(e) => onFromChange(e.target.value)} />
      <input aria-label="To date" value={to} onChange={(e) => onToChange(e.target.value)} />
    </>
  ),
}));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ push: jest.fn<AnyFn>(), query: {}, pathname: '/dashboard/executions' })));
jest.mock('@/hooks/useQuery', () => ({
  useQuery: () => ({ data: { success: true, data: { pipelines: [{ id: 'a', pipeline_name: 'pipe-a', project: 'p', organization: 'o', total: 1, succeeded: 1, failed: 0, canceled: 0, last_execution: null }] } }, loading: false, error: null, refetch: jest.fn<AnyFn>() }),
}));
const executionCount = jest.fn<AnyFn>(() => ({ key: 'k', fn: () => Promise.resolve(null) }));
jest.mock('@/lib/api-cache', () => ({ queries: { executionCount: (...a: unknown[]) => executionCount(...a) } }));

import ExecutionsPage from '../pages/dashboard/executions';

it('sends the local days\' real bounds, so the To day is included', () => {
  mockAuthGuard();
  render(<ExecutionsPage />);
  fireEvent.click(screen.getByRole('button', { name: /filters/i }));
  fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-09-21' } });
  fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-09-21' } });
  expect(executionCount).toHaveBeenLastCalledWith({
    from: localDayStartIso('2026-09-21'),
    to: localDayEndIso('2026-09-21'),
  });
});
