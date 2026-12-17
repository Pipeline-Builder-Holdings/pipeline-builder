// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Optimistic concurrency on a stakeholder report definition, for the two human
 * editors: the edit form and the Pause / Resume toggle. Each sends the
 * `updatedAt` of the definition it loaded as `expectedUpdatedAt`, so a report
 * changed since (by another member, or by an Ask edit) is refused with a 412
 * instead of overwritten, and each says so with the shared conflict message.
 * Also: the api client's `getReportDefinition`, which the Ask card re-reads with.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { ApiError } from '../src/lib/api/errors';
import { CONCURRENCY_CONFLICT_MESSAGE } from '../src/lib/api/concurrency';
import type { ApiCore } from '../src/lib/api/core';
import { stakeholderReportsApi } from '../src/lib/api/domains/stakeholder-reports';

const listReportDefinitions = jest.fn<AnyFn>();
const updateReportDefinition = jest.fn<AnyFn>();

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: {}, pathname: '/dashboard/reports', replace: jest.fn<AnyFn>(),
})));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrgAIConfig: () => Promise.resolve({ success: true, data: { providers: {}, aiEnabled: true } }),
    listReportDefinitions: (...a: unknown[]) => listReportDefinitions(...a),
    listReportRecipients: () => Promise.resolve({ success: true, data: { recipients: [] } }),
    getReportPolicy: () => Promise.resolve({ success: true, data: { policy: { externalSharing: true, recipientDomains: null, requireApproval: true } } }),
    getReportDeliveryStatus: () => Promise.resolve({ success: true, data: { emailAvailable: true } }),
    listReportRuns: () => Promise.resolve({ success: true, data: { runs: [] } }),
    updateReportDefinition: (...a: unknown[]) => updateReportDefinition(...a),
  },
}));

import { ReportDefinitionForm } from '@/components/reports/stakeholder/ReportDefinitionForm';
import { StakeholderTab } from '@/components/reports/tabs/StakeholderTab';

const LOADED_AT = '2026-12-01T10:00:00.123Z';
const definition = (over: Record<string, unknown> = {}) => ({
  id: 'd1', name: 'Weekly', template: 'weekly_delivery', sections: ['success_rate'], cadence: 'weekly', timezone: 'UTC',
  weekStart: 'monday', scope: { kind: 'org' }, recipients: [], autoSend: false, aiProvider: null, isActive: true,
  pausedReason: null, ownerId: 'u1', nextRunAt: null, lastRunAt: null,
  createdAt: '2026-09-01T00:00:00Z', updatedAt: LOADED_AT, ...over,
});
const conflict = () => new ApiError('Precondition failed', 412, 'PRECONDITION_FAILED');

beforeEach(() => {
  jest.clearAllMocks();
  listReportDefinitions.mockResolvedValue({ success: true, data: { definitions: [definition()] } });
  updateReportDefinition.mockResolvedValue({ success: true, data: { definition: definition() } });
});

const renderForm = () => render(
  <ReportDefinitionForm
    definition={definition() as never}
    recipients={[]}
    canRollup
    canPublish
    onSaved={jest.fn<AnyFn>()}
    onCancel={jest.fn<AnyFn>()}
  />,
);

describe('the edit form', () => {
  it('sends the updatedAt of the report it loaded', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateReportDefinition).toHaveBeenCalled());
    expect(updateReportDefinition.mock.calls[0]![1]).toMatchObject({ name: 'Renamed', expectedUpdatedAt: LOADED_AT });
  });

  it('a 412 shows the conflict message', async () => {
    updateReportDefinition.mockRejectedValue(conflict());
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(CONCURRENCY_CONFLICT_MESSAGE)).toBeInTheDocument();
  });
});

const renderTab = () => render(
  <StakeholderTab enabled orgId="acme" canAuthor canShare canRollup={false} canAdmin onStatus={jest.fn<AnyFn>()} />,
);

describe('the Pause / Resume toggle', () => {
  it('sends isActive with the updatedAt of the listed report', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Pause/ }));
    await waitFor(() => expect(updateReportDefinition).toHaveBeenCalled());
    expect(updateReportDefinition).toHaveBeenCalledWith('d1', { isActive: false, expectedUpdatedAt: LOADED_AT });
  });

  it('a 412 shows the conflict message', async () => {
    updateReportDefinition.mockRejectedValue(conflict());
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Pause/ }));
    expect(await screen.findByText(CONCURRENCY_CONFLICT_MESSAGE)).toBeInTheDocument();
  });
});

describe('getReportDefinition', () => {
  it('reads one definition by its encoded id', async () => {
    const request = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { definition: definition() } });
    const api = stakeholderReportsApi({ request, proposedByHeader: () => ({}) } as unknown as ApiCore);
    await api.getReportDefinition('d 1');
    expect(request).toHaveBeenCalledWith('/api/reports/stakeholder/definitions/d%201', { signal: undefined });
  });
});
