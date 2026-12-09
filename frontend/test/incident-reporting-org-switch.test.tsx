// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Incident reporting across an organization switch. The page stays mounted
 * when the org switcher swaps the active org; the card read its settings and
 * recent incidents once, so after a switch it showed the PREVIOUS org's
 * correlation window and incidents as the new org's.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

let user = { organizationId: 'org-a' };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user })));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ query: {}, replace: jest.fn<AnyFn>() })));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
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

import { IncidentReportingSettings } from '../src/components/settings/IncidentReportingSettings';

const incident = (id: string) => ({
  incidentId: id, environment: 'production', severity: 'critical', openedAt: '2026-08-01T00:00:00Z', resolvedAt: null,
  createdAt: '2026-08-01T00:00:01Z', resolved: false, correlatedExecutionId: null, deployCompletedAt: null,
});

beforeEach(() => {
  jest.clearAllMocks();
  user = { organizationId: 'org-a' };
  getIncidentSettings.mockImplementation(async () => ({ incidentWindowHours: user.organizationId === 'org-a' ? 6 : 48, defaultWindowHours: 24 }));
  listIncidents.mockImplementation(async () => ({
    success: true,
    data: { incidents: [incident(user.organizationId === 'org-a' ? 'pd-alpha' : 'pd-beta')], pagination: { limit: 25, offset: 0, hasMore: false } },
  }));
});

describe('IncidentReportingSettings — switching organization', () => {
  it('re-reads the incidents for the new org', async () => {
    const { rerender } = render(<IncidentReportingSettings readOnly={false} />);
    fireEvent.click(screen.getByRole('tab', { name: /^Test & history$/ }));
    expect(await screen.findByText('pd-alpha')).toBeInTheDocument();

    user = { organizationId: 'org-b' };
    rerender(<IncidentReportingSettings readOnly={false} />);
    expect(await screen.findByText('pd-beta')).toBeInTheDocument();
    expect(screen.queryByText('pd-alpha')).not.toBeInTheDocument();
  });

  it('re-reads the correlation window for the new org', async () => {
    const { rerender } = render(<IncidentReportingSettings readOnly={false} />);
    fireEvent.click(screen.getByRole('tab', { name: /^Providers$/ }));
    expect(await screen.findByText('6h')).toBeInTheDocument();

    user = { organizationId: 'org-b' };
    rerender(<IncidentReportingSettings readOnly={false} />);
    await waitFor(() => expect(screen.getByText('48h')).toBeInTheDocument());
  });
});
