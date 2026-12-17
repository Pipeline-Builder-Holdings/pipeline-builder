// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Reports form reads the shared report catalog — the list the reporting
 * route validates with and Ask drafts from — instead of keeping its own:
 * templates (label, description, cadence, default sections), cadences, week
 * starts, and the timezone rule.
 */

import { beforeEach, describe, it, expect, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  REPORT_CADENCES, REPORT_CADENCE_LABELS, REPORT_SCOPE_KINDS, REPORT_SCOPE_KIND_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, REPORT_TEMPLATE_IDS, WEEK_STARTS, WEEK_START_LABELS,
} from '@pipeline-builder/api-core/report-catalog';
import { permissionLabel } from '@pipeline-builder/api-core/permissions';
import type { AnyFn } from './helpers/mock-fn';

const createReportDefinition = jest.fn<AnyFn>();
const updateReportDefinition = jest.fn<AnyFn>();

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrgAIConfig: () => Promise.resolve({ success: true, data: { providers: {}, aiEnabled: true } }),
    createReportDefinition: (...a: unknown[]) => createReportDefinition(...a),
    updateReportDefinition: (...a: unknown[]) => updateReportDefinition(...a),
  },
}));

import { ReportDefinitionForm } from '@/components/reports/stakeholder/ReportDefinitionForm';

const renderForm = (orgDefaults?: { timezone?: string | null; weekStart?: string | null }) => render(
  <ReportDefinitionForm
    recipients={[]}
    canRollup
    canPublish
    {...(orgDefaults ? { orgDefaults } : {})}
    onSaved={jest.fn<AnyFn>()}
    onCancel={jest.fn<AnyFn>()}
  />,
);

const select = (label: RegExp) => screen.getByRole('combobox', { name: label }) as HTMLSelectElement;
const options = (el: HTMLSelectElement) => Array.from(el.options).map((o) => [o.value, o.textContent]);

describe('the Reports form reads the catalog', () => {
  it('offers the catalog templates, in catalog order, with the catalog labels', () => {
    renderForm();
    expect(options(select(/Template/))).toEqual(REPORT_TEMPLATE_IDS.map((id) => [id, REPORT_TEMPLATES[id].label]));
    expect(screen.getByText(REPORT_TEMPLATES.weekly_delivery.description)).toBeTruthy();
  });

  it('offers the catalog cadences, and picking a template moves the cadence to the template\'s', () => {
    renderForm();
    expect(options(select(/Cadence/))).toEqual(REPORT_CADENCES.map((c) => [c, REPORT_CADENCE_LABELS[c]]));
    fireEvent.change(select(/Template/), { target: { value: 'quarterly_review' } });
    expect(select(/Cadence/).value).toBe(REPORT_TEMPLATES.quarterly_review.cadence);
    expect(screen.getByText(REPORT_TEMPLATES.quarterly_review.description)).toBeTruthy();
  });

  // Not marked locked: the form is only reachable with the Stakeholder Reports
  // add-on, which covers every gated section inside a report (the catalog's
  // REPORT_FEATURE_SUBSTITUTES), so a "needs Advanced Reporting" mark here would be wrong.
  it('lists the template\'s default sections from the catalog, none marked locked', () => {
    renderForm();
    fireEvent.change(select(/Template/), { target: { value: 'monthly_health' } });
    const list = screen.getByTestId('report-template-sections');
    const items = within(list).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(items).toHaveLength(REPORT_TEMPLATES.monthly_health.sections.length);
    REPORT_TEMPLATES.monthly_health.sections.forEach((id, i) => {
      expect(items[i]).toContain(REPORT_SECTIONS[id].label);
      expect(items[i]).not.toMatch(/locked|Advanced Reporting/i);
    });
  });

  it('offers the catalog scope kinds', () => {
    renderForm();
    expect(options(select(/Covers/))).toEqual(REPORT_SCOPE_KINDS.map((k) => [k, REPORT_SCOPE_KIND_LABELS[k]]));
  });

  it('offers the catalog week starts', () => {
    renderForm();
    expect(options(select(/Week starts on/))).toEqual(WEEK_STARTS.map((w) => [w, WEEK_START_LABELS[w]]));
  });

  it('never offers a timezone the server would refuse, even as the org default', () => {
    renderForm({ timezone: 'Not/A_Zone' });
    const zones = Array.from(select(/Timezone/).options).map((o) => o.value);
    expect(zones).not.toContain('Not/A_Zone');
    expect(zones).toContain('UTC');
    expect(zones).not.toContain('');
  });

  it('keeps a valid org default that is outside the short list', () => {
    renderForm({ timezone: 'America/Phoenix' });
    expect(select(/Timezone/).value).toBe('America/Phoenix');
  });
});

/** A saved report as the list returns it. */
const saved = (over: Record<string, unknown> = {}) => ({
  id: 'def-1', name: 'Weekly', template: 'weekly_delivery', sections: ['success_rate', 'dora'],
  cadence: 'weekly', timezone: 'UTC', weekStart: 'monday', scope: { kind: 'org' }, recipients: ['r1'],
  autoSend: false, aiProvider: null, isActive: true, pausedReason: null, ownerId: 'u1',
  nextRunAt: null, lastRunAt: null, createdAt: '', updatedAt: '', ...over,
}) as never;

const renderEdit = (definition: unknown, perms: { canRollup?: boolean; canPublish?: boolean } = {}) => render(
  <ReportDefinitionForm
    definition={definition as never}
    recipients={[{ id: 'r1', email: 'lead@example.com', deliverable: true } as never]}
    canRollup={perms.canRollup ?? true}
    canPublish={perms.canPublish ?? true}
    onSaved={jest.fn<AnyFn>()}
    onCancel={jest.fn<AnyFn>()}
  />,
);

const saveAndReadBody = async (): Promise<Record<string, unknown>> => {
  updateReportDefinition.mockResolvedValue({ success: true, data: { definition: saved() } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(updateReportDefinition).toHaveBeenCalled());
  return updateReportDefinition.mock.calls[0]![1] as Record<string, unknown>;
};

describe('the Reports form keeps a report\'s own sections', () => {
  beforeEach(() => { updateReportDefinition.mockReset(); createReportDefinition.mockReset(); });

  // The form always sends `template`, and a PUT that names a template resets the
  // sections to that template's unless it names them too: a rename must not wipe
  // a report's chosen sections (Ask and the CLI both save custom lists).
  it('shows a saved report\'s sections and sends them back on an edit', async () => {
    renderEdit(saved());
    const items = within(screen.getByTestId('report-template-sections')).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual([REPORT_SECTIONS.success_rate.label, REPORT_SECTIONS.dora.label]);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Renamed' } });
    expect(await saveAndReadBody()).toMatchObject({ name: 'Renamed', sections: ['success_rate', 'dora'] });
  });

  it('picking another template moves the sections to that template\'s', async () => {
    renderEdit(saved());
    fireEvent.change(select(/Template/), { target: { value: 'monthly_health' } });
    const items = within(screen.getByTestId('report-template-sections')).getAllByRole('listitem');
    expect(items).toHaveLength(REPORT_TEMPLATES.monthly_health.sections.length);
    expect(await saveAndReadBody()).toMatchObject({ template: 'monthly_health', sections: [...REPORT_TEMPLATES.monthly_health.sections] });
  });
});

describe('the Reports form sends permission-gated fields only when they change', () => {
  beforeEach(() => { updateReportDefinition.mockReset(); });

  // The route refuses an edit that re-sends `autoSend: true` or the recipients of
  // an auto-sending report without `reports:publish`, and one that re-sends a
  // rollup scope without `reports:rollup` — so an unchanged value must stay out
  // of the body, or an author without those permissions cannot even rename it.
  it('a rename of an auto-sending rollup report carries no autoSend, recipients or scope', async () => {
    renderEdit(saved({ autoSend: true, scope: { kind: 'rollup' } }), { canRollup: false, canPublish: false });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Renamed' } });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ name: 'Renamed' });
    expect(body).not.toHaveProperty('autoSend');
    expect(body).not.toHaveProperty('recipients');
    expect(body).not.toHaveProperty('scope');
  });

  it('a changed field is sent', async () => {
    renderEdit(saved());
    fireEvent.click(screen.getByRole('checkbox', { name: /Publish automatically/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /lead@example.com/ }));
    fireEvent.change(select(/Covers/), { target: { value: 'rollup' } });
    expect(await saveAndReadBody()).toMatchObject({ autoSend: true, recipients: [], scope: { kind: 'rollup' } });
  });

  it('auto-send cannot be turned on without the publish permission', () => {
    renderEdit(saved(), { canPublish: false });
    expect(screen.getByRole('checkbox', { name: /Publish automatically/ })).toBeDisabled();
    expect(screen.getByText(new RegExp(`needs the .${permissionLabel('reports:publish')}. permission`))).toBeInTheDocument();
  });

  it('an auto-send report can still be turned off without it', () => {
    renderEdit(saved({ autoSend: true }), { canPublish: false });
    expect(screen.getByRole('checkbox', { name: /Publish automatically/ })).toBeEnabled();
  });
});
