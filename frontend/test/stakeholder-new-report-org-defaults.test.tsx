// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A new stakeholder report starts in the ORGANIZATION's default timezone and
 * week start (reporting settings) when an admin set them. The create form used
 * to seed the browser's zone and Monday unconditionally — and since it always
 * sends both, the server's own policy fallback never applied to a report made
 * in the web app, contrary to what the settings card promises. And a report
 * saved in a zone outside the form's short list (made from the CLI) shows that
 * zone when edited, not whichever option happens to be first.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const listReportDefinitions = jest.fn<AnyFn>();
let mockPolicy: Record<string, unknown> = {};
const listReportRuns = jest.fn<AnyFn>();
const getReportRun = jest.fn<AnyFn>();
const deleteReportDefinition = jest.fn<AnyFn>();

jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  isReady: true, query: {}, pathname: '/dashboard/reports', replace: jest.fn<AnyFn>(),
})));

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listReportDefinitions: (...a: unknown[]) => listReportDefinitions(...a),
    listReportRecipients: () => Promise.resolve({ success: true, data: { recipients: [] } }),
    getReportPolicy: () => Promise.resolve({ success: true, data: { policy: mockPolicy } }),
    getReportDeliveryStatus: () => Promise.resolve({ success: true, data: { emailAvailable: true } }),
    listReportRuns: (...a: unknown[]) => listReportRuns(...a),
    getReportRun: (...a: unknown[]) => getReportRun(...a),
    deleteReportDefinition: (...a: unknown[]) => deleteReportDefinition(...a),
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

const select = (name: RegExp) => screen.getByRole('combobox', { name });

describe('StakeholderTab new report defaults', () => {
  it('seeds the org default timezone and week start', async () => {
    mockPolicy = { externalSharing: true, recipientDomains: null, requireApproval: true, defaultTimezone: 'Asia/Tokyo', defaultWeekStart: 'sunday' };
    renderTab();
    await screen.findByRole('button', { name: 'Weekly' });
    fireEvent.click(screen.getAllByRole('button', { name: 'New report' })[0]!);

    expect(select(/^Timezone/)).toHaveValue('Asia/Tokyo');
    expect(select(/^Week starts on/)).toHaveValue('sunday');
  });

  it('falls back to the browser zone and Monday without org defaults', async () => {
    mockPolicy = { externalSharing: true, recipientDomains: null, requireApproval: true, defaultTimezone: null, defaultWeekStart: null };
    renderTab();
    await screen.findByRole('button', { name: 'Weekly' });
    fireEvent.click(screen.getAllByRole('button', { name: 'New report' })[0]!);

    expect(select(/^Timezone/)).toHaveValue(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(select(/^Week starts on/)).toHaveValue('monday');
  });

  it('editing a report keeps a saved zone that is not on the short list', async () => {
    mockPolicy = { externalSharing: true, recipientDomains: null, requireApproval: true, defaultTimezone: null, defaultWeekStart: null };
    listReportDefinitions.mockResolvedValue({ success: true, data: { definitions: [{ ...definition('d1', 'Weekly'), timezone: 'America/Phoenix' }] } });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));

    expect(select(/^Timezone/)).toHaveValue('America/Phoenix');
  });
});
