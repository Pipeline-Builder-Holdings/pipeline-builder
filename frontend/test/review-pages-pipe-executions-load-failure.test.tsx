// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Executions page, failed read: the retry banner says the read failed, and
 * nothing below it claims the org has "no runs yet" — a failed read is not an
 * empty one.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
jest.mock('@/components/reports/IngestFreshness', () => ({ IngestFreshness: () => null }));
jest.mock('@/components/reports/useReportData', () => ({ useIngestHealth: () => ({ data: null, loading: false, error: null }) }));
jest.mock('@/hooks/useExecutionStatusStream', () => ({ useExecutionStatusStream: () => ({ connected: false }) }));
jest.mock('@/components/reports/ReportHelpers', () => ({ DateRangePicker: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ push: jest.fn<AnyFn>(), query: {}, pathname: '/dashboard/executions' })));

jest.mock('@/hooks/useQuery', () => ({
  useQuery: () => ({ data: null, loading: false, error: new Error('reporting down'), refetch: jest.fn<AnyFn>() }),
}));

import ExecutionsPage from '../pages/dashboard/executions';

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard();
});

it('does not report "no runs" when the read failed', () => {
  render(<ExecutionsPage />);
  expect(screen.getByText('reporting down')).toBeInTheDocument();
  expect(screen.queryByText('No runs yet')).not.toBeInTheDocument();
  expect(screen.queryByText('No executions yet')).not.toBeInTheDocument();
  expect(screen.getByText(/couldn.t load this list/i)).toBeInTheDocument();
});
