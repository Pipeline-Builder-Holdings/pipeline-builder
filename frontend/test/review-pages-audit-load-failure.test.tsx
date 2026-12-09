// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A failed audit read must not read as "No events have been recorded yet" (it
 * offers a retry instead), and an org-scoped reader is not told the log is
 * "System-wide".
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import type { ReactNode } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

const authGuard = mockAuthGuard();
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: {}, pathname: '/dashboard/audit', replace: jest.fn<AnyFn>() })));
jest.mock('@/components/ui/DashboardLayout', () => ({
  __esModule: true,
  DashboardLayout: ({ children, subtitle }: { children: ReactNode; subtitle?: ReactNode }) => <div><p data-testid="subtitle">{subtitle}</p>{children}</div>,
}));

const listAuditEvents = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listAuditEvents: (...a: unknown[]) => listAuditEvents(...a), verifyAuditChain: jest.fn() },
}));

import AuditPage from '../pages/dashboard/audit';

const empty = { success: true, data: { events: [], pagination: { total: 0, offset: 0, limit: 50, hasMore: false } } };

beforeEach(() => {
  listAuditEvents.mockReset();
  authGuard.isSuperAdmin = false;
});

describe('AuditPage — a failed read', () => {
  it('is not presented as an empty log, and can be retried', async () => {
    listAuditEvents.mockRejectedValueOnce(new Error('audit service down')).mockResolvedValue(empty);
    render(<AuditPage />);
    expect(await screen.findByText(/audit service down/)).toBeInTheDocument();
    expect(screen.queryByText(/no events have been recorded yet/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText(/no events have been recorded yet/i)).toBeInTheDocument();
    await waitFor(() => expect(listAuditEvents).toHaveBeenCalledTimes(2));
  });
});

describe('AuditPage — subtitle states the scope', () => {
  it('says this organization for an org-scoped reader', async () => {
    listAuditEvents.mockResolvedValue(empty);
    render(<AuditPage />);
    await screen.findByText(/no events have been recorded yet/i);
    expect(screen.getByTestId('subtitle')).toHaveTextContent(/this organization/i);
  });

  it('says system-wide for a super admin', async () => {
    authGuard.isSuperAdmin = true;
    listAuditEvents.mockResolvedValue(empty);
    render(<AuditPage />);
    await screen.findByText(/no events have been recorded yet/i);
    expect(screen.getByTestId('subtitle')).toHaveTextContent(/system-wide/i);
  });
});
