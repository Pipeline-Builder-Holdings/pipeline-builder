// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Recent incidents keeps the previous page on screen while the next one loads.
 * When that next page FAILED, the failure was only shown for an empty list — so
 * "Older" silently left page 1's rows on screen, labelled "Showing 26–50", with
 * no error and no way to retry. A failed page read must say so.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { IncidentReportingSettings } from '../src/components/settings/IncidentReportingSettings';

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ query: {}, replace: jest.fn<AnyFn>() })));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' } })));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() })));
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

const getIncidentSettings = jest.fn<AnyFn>();
const listIncidents = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getIncidentSettings: (...a: unknown[]) => getIncidentSettings(...a),
    listIncidents: (...a: unknown[]) => listIncidents(...a),
  },
}));

const incident = (id: string) => ({
  incidentId: id, environment: 'production', severity: 'critical', openedAt: '2026-08-01T00:00:00Z', resolvedAt: null,
  createdAt: '2026-08-01T00:00:01Z', resolved: false, correlatedExecutionId: null, deployCompletedAt: null,
});

beforeEach(() => {
  jest.clearAllMocks();
  getIncidentSettings.mockResolvedValue({ incidentWindowHours: null, defaultWindowHours: 24 });
  listIncidents.mockImplementation(async ({ offset }: { offset: number }) => {
    if (offset > 0) throw new Error('Incident store unavailable');
    return { success: true, data: { incidents: [incident('pd-1')], pagination: { limit: 25, offset: 0, hasMore: true } } };
  });
});

describe('IncidentReportingSettings — a failed page of recent incidents', () => {
  it('shows the failure instead of the previous page passed off as the next', async () => {
    render(<IncidentReportingSettings readOnly={false} />);
    fireEvent.click(screen.getByRole('tab', { name: /^Test & history$/ }));
    expect(await screen.findByText('pd-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /older/i }));
    await waitFor(() => expect(listIncidents).toHaveBeenCalledTimes(2));

    expect(await screen.findByText(/Incident store unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/Showing 26/)).not.toBeInTheDocument();
  });
});
