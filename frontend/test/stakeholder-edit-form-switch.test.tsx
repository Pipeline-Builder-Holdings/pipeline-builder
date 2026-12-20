// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Stakeholder reports: the definition form always belongs to the definition
 * being edited. Clicking Edit on a second report while the first one's form is
 * open must show the SECOND report's values — a reused form kept the first
 * one's, so Save wrote report A's name and schedule onto report B. And
 * deleting the report being edited closes its form.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const listReportDefinitions = jest.fn<AnyFn>();
const listReportRuns = jest.fn<AnyFn>();
const getReportRun = jest.fn<AnyFn>();
const deleteReportDefinition = jest.fn<AnyFn>();
const updateReportDefinition = jest.fn<AnyFn>();

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: {}, pathname: '/dashboard/reports', replace: jest.fn<AnyFn>(),
})));

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listReportDefinitions: (...a: unknown[]) => listReportDefinitions(...a),
    listReportRecipients: () => Promise.resolve({ success: true, data: { recipients: [] } }),
    getReportPolicy: () => Promise.resolve({ success: true, data: { policy: { externalSharing: true, recipientDomains: null, requireApproval: true } } }),
    getReportDeliveryStatus: () => Promise.resolve({ success: true, data: { emailAvailable: true } }),
    listReportRuns: (...a: unknown[]) => listReportRuns(...a),
    getReportRun: (...a: unknown[]) => getReportRun(...a),
    deleteReportDefinition: (...a: unknown[]) => deleteReportDefinition(...a),
    updateReportDefinition: (...a: unknown[]) => updateReportDefinition(...a),
  },
}));

// The review is stubbed with a piece of MOUNT-TIME state, standing in for the
// real one's per-run state (notes draft, minted token): if the component were
// reused across runs it would keep showing the first run's id.
jest.mock('@/components/reports/stakeholder/ReportReview', () => ({
  __esModule: true,
  ReportReview: ({ run }: { run: { id: string } }) => {
    const [mountedFor] = useState(run.id);
    return <div data-testid="review">{`review:${mountedFor}`}</div>;
  },
}));

import { StakeholderTab } from '@/components/reports/tabs/StakeholderTab';

const definition = (id: string, name: string) => ({
  id, name, template: 'weekly_delivery', sections: ['success_rate'], cadence: 'weekly', timezone: 'UTC',
  weekStart: 'monday', scope: { kind: 'org' }, recipients: [], autoSend: false, isActive: true,
  pausedReason: null, ownerId: 'u1', nextRunAt: null, lastRunAt: null,
  createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
});
const run = (id: string, definitionId: string, periodLabel: string) => ({
  id, definitionId, periodLabel, periodStart: '', periodEnd: '', version: 1, status: 'draft',
  leadNotes: null, aiDraft: null, aiDraftRefusal: null, failureReason: null, publishedAt: null, publishedBy: null, supersededBy: null, createdAt: '',
});

const renderTab = () => render(
  <StakeholderTab enabled orgId="acme" canAuthor canShare canRollup={false} canAdmin onStatus={jest.fn<AnyFn>()} />,
);

beforeEach(() => {
  jest.clearAllMocks();
  listReportDefinitions.mockResolvedValue({ success: true, data: { definitions: [definition('d1', 'Weekly'), definition('d2', 'Monthly')] } });
  listReportRuns.mockImplementation((defId: unknown) => Promise.resolve({
    success: true,
    data: { runs: defId === 'd1' ? [run('r1', 'd1', '2026-W38'), run('r2', 'd1', '2026-W39')] : [run('r9', 'd2', '2026-09')] },
  }));
  getReportRun.mockImplementation((id: unknown) => Promise.resolve({ success: true, data: { run: run(String(id), 'd1', 'x') } }));
  deleteReportDefinition.mockResolvedValue({ success: true, data: { deleted: true } });
});

const nameInput = () => screen.getByRole('textbox', { name: /^Name/ });

describe('StakeholderTab edit form', () => {
  it('switching Edit to another report shows and saves that report', async () => {
    updateReportDefinition.mockImplementation((id: unknown) => Promise.resolve({ success: true, data: { definition: definition(String(id), 'x') } }));
    renderTab();
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]!);
    expect(nameInput()).toHaveValue('Weekly');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
    expect(nameInput()).toHaveValue('Monthly');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(updateReportDefinition).toHaveBeenCalledWith('d2', expect.objectContaining({ name: 'Monthly' }));
  });

  it('asks before Edit on another report replaces an edited form', async () => {
    renderTab();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit' }))[0]!);
    fireEvent.change(nameInput(), { target: { value: 'Weekly, renamed' } });

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(nameInput()).toHaveValue('Weekly, renamed');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(nameInput()).toHaveValue('Monthly');
  });

  it('deleting the report being edited closes its form', async () => {
    renderTab();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit' }))[0]!);
    expect(nameInput()).toHaveValue('Weekly');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Weekly' }));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Delete report' })); });

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument());
  });
});
