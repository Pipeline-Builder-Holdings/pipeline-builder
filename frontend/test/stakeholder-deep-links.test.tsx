// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Deep links to one stakeholder report and one of its runs:
 *
 *   /dashboard/reports?tab=stakeholder&definition=<id>[&run=<id>]
 *
 *  - the link opens that report, and that run's review screen;
 *  - Back/Forward (the query moving under the page) follows;
 *  - picking a report or a run writes it to the URL, so it can be linked;
 *  - an unknown or foreign id shows the list with a "not found" notice, never an error;
 *  - an id that is not a UUID is ignored;
 *  - the Reports page drops both keys when the top tab changes.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockRouter } from './helpers/pageMocks';
import { ApiError } from '@/lib/api/errors';

const listReportDefinitions = jest.fn<AnyFn>();
const listReportRuns = jest.fn<AnyFn>();
const getReportRun = jest.fn<AnyFn>();

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule());

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listReportDefinitions: (...a: unknown[]) => listReportDefinitions(...a),
    listReportRecipients: () => Promise.resolve({ success: true, data: { recipients: [] } }),
    getReportPolicy: () => Promise.resolve({ success: true, data: { policy: { externalSharing: false, recipientDomains: null, requireApproval: true } } }),
    getReportDeliveryStatus: () => Promise.resolve({ success: true, data: { emailAvailable: true } }),
    listReportRuns: (...a: unknown[]) => listReportRuns(...a),
    getReportRun: (...a: unknown[]) => getReportRun(...a),
  },
}));

jest.mock('@/components/reports/stakeholder/ReportReview', () => ({
  __esModule: true,
  ReportReview: ({ run }: { run: { id: string } }) => <div data-testid="review">{`review:${run.id}`}</div>,
}));

import { StakeholderTab } from '@/components/reports/tabs/StakeholderTab';
import { invalidate } from '@/lib/api-cache';
import { REPORTS_CLEAR_ON_SELECT } from '@/lib/page-tabs/reports';
import { REPORT_DEFINITION_PARAM, REPORT_RUN_PARAM, reportDefinitionHref, reportIdParam } from '@/lib/report-links';

const DEF_ONE = '11111111-1111-4111-8111-111111111111';
const DEF_TWO = '22222222-2222-4222-8222-222222222222';
const RUN_ONE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN_TWO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UNKNOWN = '99999999-9999-4999-8999-999999999999';

const definition = (id: string, name: string) => ({
  id, name, template: 'weekly_delivery', sections: ['success_rate'], cadence: 'weekly', timezone: 'UTC',
  weekStart: 'monday', scope: { kind: 'org' }, recipients: [], autoSend: false, isActive: true,
  pausedReason: null, ownerId: 'u1', nextRunAt: null, lastRunAt: null,
  createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
});
const run = (id: string, definitionId: string, periodLabel: string) => ({
  id, definitionId, periodLabel, periodStart: '', periodEnd: '', version: 1, status: 'ready_for_review',
  leadNotes: null, aiDraft: null, aiDraftRefusal: null, failureReason: null, publishedAt: null, publishedBy: null, supersededBy: null, createdAt: '',
});
const RUNS: Record<string, ReturnType<typeof run>[]> = {
  [DEF_ONE]: [run(RUN_ONE, DEF_ONE, '2026-W38'), run(RUN_TWO, DEF_ONE, '2026-W39')],
  [DEF_TWO]: [],
};

const tab = () => <StakeholderTab enabled orgId="acme" canAuthor canShare canRollup={false} canAdmin onStatus={jest.fn<AnyFn>()} />;

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder' } });
  listReportDefinitions.mockResolvedValue({ success: true, data: { definitions: [definition(DEF_ONE, 'Weekly'), definition(DEF_TWO, 'Monthly')] } });
  listReportRuns.mockImplementation((id: unknown) => Promise.resolve({ success: true, data: { runs: RUNS[String(id)] ?? [] } }));
  getReportRun.mockImplementation((id: unknown) => {
    const found = Object.values(RUNS).flat().find((r) => r.id === id);
    return found ? Promise.resolve({ success: true, data: { run: found } }) : Promise.reject(new ApiError('Report run not found', 404));
  });
});

describe('report deep links', () => {
  it('the link helper builds the URL the tab reads', () => {
    expect(reportDefinitionHref(DEF_ONE)).toBe(`/dashboard/reports?tab=stakeholder&definition=${DEF_ONE}`);
    expect(reportDefinitionHref(DEF_ONE, RUN_ONE)).toBe(`/dashboard/reports?tab=stakeholder&definition=${DEF_ONE}&run=${RUN_ONE}`);
    expect([REPORT_DEFINITION_PARAM, REPORT_RUN_PARAM]).toEqual(['definition', 'run']);
    expect(reportIdParam(DEF_ONE)).toBe(DEF_ONE);
    expect(reportIdParam([DEF_ONE, DEF_TWO])).toBe(DEF_ONE);
    expect(reportIdParam('d1')).toBeNull();
    expect(reportIdParam(`${DEF_ONE}' OR 1=1`)).toBeNull();
    expect(reportIdParam(undefined)).toBeNull();
  });

  it('?definition= opens that report', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: DEF_ONE } });
    render(tab());
    expect(await screen.findByRole('button', { name: '2026-W38' })).toBeInTheDocument();
    expect(listReportRuns).toHaveBeenCalledWith(DEF_ONE, expect.anything());
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
  });

  it('&run= opens that run\'s review', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: DEF_ONE, run: RUN_TWO } });
    render(tab());
    expect(await screen.findByTestId('review')).toHaveTextContent(`review:${RUN_TWO}`);
  });

  it('follows Back and Forward', async () => {
    const router = mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: DEF_ONE, run: RUN_ONE } });
    const { rerender } = render(tab());
    expect(await screen.findByTestId('review')).toHaveTextContent(`review:${RUN_ONE}`);

    // Back: to the report with no run open.
    router.query = { tab: 'stakeholder', definition: DEF_ONE };
    rerender(tab());
    await waitFor(() => expect(screen.queryByTestId('review')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '2026-W38' })).toBeInTheDocument();

    // Back again: nothing open.
    router.query = { tab: 'stakeholder' };
    rerender(tab());
    await waitFor(() => expect(screen.queryByRole('button', { name: '2026-W38' })).not.toBeInTheDocument());

    // Forward twice: the run again.
    router.query = { tab: 'stakeholder', definition: DEF_ONE, run: RUN_ONE };
    rerender(tab());
    expect(await screen.findByTestId('review')).toHaveTextContent(`review:${RUN_ONE}`);
  });

  it('picking a report and a run writes them to the URL', async () => {
    const router = mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', panel: 'reports' } });
    render(tab());
    fireEvent.click(await screen.findByRole('button', { name: 'Weekly' }));
    expect(router.push).toHaveBeenLastCalledWith(
      { query: { tab: 'stakeholder', panel: 'reports', definition: DEF_ONE } }, undefined, { shallow: true },
    );
    fireEvent.click(await screen.findByRole('button', { name: '2026-W39' }));
    expect(router.push).toHaveBeenLastCalledWith(
      { query: { tab: 'stakeholder', panel: 'reports', definition: DEF_ONE, run: RUN_TWO } }, undefined, { shallow: true },
    );
  });

  it('an unknown report id shows the list with a notice, not an error', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: UNKNOWN } });
    render(tab());
    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(/report wasn.t found/i);
    expect(screen.getByRole('button', { name: 'Weekly' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(listReportRuns).not.toHaveBeenCalled();
  });

  it('a run under a report that is not in the list is never fetched', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: UNKNOWN, run: RUN_ONE } });
    render(tab());
    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(/report wasn.t found/i);
    expect(getReportRun).not.toHaveBeenCalled();
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
  });

  it('an unknown or foreign run id shows a notice, not an error', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: DEF_ONE, run: UNKNOWN } });
    render(tab());
    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(/run wasn.t found/i);
    expect(await screen.findByRole('button', { name: '2026-W38' })).toBeInTheDocument();
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a run of a different report is treated as not found', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: DEF_TWO, run: RUN_ONE } });
    render(tab());
    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(/run wasn.t found/i);
    expect(screen.queryByTestId('review')).not.toBeInTheDocument();
  });

  it('ignores an id that is not a UUID', async () => {
    mockRouter({ pathname: '/dashboard/reports', query: { tab: 'stakeholder', definition: 'Weekly', run: '../admin' } });
    render(tab());
    expect(await screen.findByRole('button', { name: 'Weekly' })).toBeInTheDocument();
    expect(listReportRuns).not.toHaveBeenCalled();
    expect(getReportRun).not.toHaveBeenCalled();
    expect(screen.queryByTestId('report-not-found')).not.toBeInTheDocument();
  });

  it('the Reports page drops both keys when the top tab changes', () => {
    expect(REPORTS_CLEAR_ON_SELECT).toEqual(expect.arrayContaining(['sub', 'panel', REPORT_DEFINITION_PARAM, REPORT_RUN_PARAM]));
  });

  it('a row names its cadence and week start by the catalog labels', async () => {
    render(tab());
    expect(await screen.findAllByText(/^Weekly · UTC · weeks start Monday/)).toHaveLength(2);
  });

  it('a report created elsewhere (the Ask card) refreshes the list', async () => {
    render(tab());
    expect(await screen.findByRole('button', { name: 'Weekly' })).toBeInTheDocument();
    expect(listReportDefinitions).toHaveBeenCalledTimes(1);
    listReportDefinitions.mockResolvedValue({
      success: true,
      data: { definitions: [definition(DEF_ONE, 'Weekly'), definition(DEF_TWO, 'Monthly'), definition(UNKNOWN, 'Quarterly')] },
    });
    act(() => { invalidate.reportDefinitions(); });
    expect(await screen.findByRole('button', { name: 'Quarterly' })).toBeInTheDocument();
    expect(listReportDefinitions).toHaveBeenCalledTimes(2);
  });
});
