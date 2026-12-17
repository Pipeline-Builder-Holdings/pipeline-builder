// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Reports form reads the shared report catalog — the list the reporting
 * route validates with and Ask drafts from — instead of keeping its own:
 * templates (label, description, cadence, default sections), cadences, week
 * starts, and the timezone rule.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  REPORT_CADENCES, REPORT_CADENCE_LABELS, REPORT_SCOPE_KINDS, REPORT_SCOPE_KIND_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, REPORT_TEMPLATE_IDS, WEEK_STARTS, WEEK_START_LABELS,
} from '@pipeline-builder/api-core/report-catalog';
import type { AnyFn } from './helpers/mock-fn';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrgAIConfig: () => Promise.resolve({ success: true, data: { providers: {}, aiEnabled: true } }),
    createReportDefinition: jest.fn(),
  },
}));

import { ReportDefinitionForm } from '@/components/reports/stakeholder/ReportDefinitionForm';

const renderForm = (orgDefaults?: { timezone?: string | null; weekStart?: string | null }) => render(
  <ReportDefinitionForm
    recipients={[]}
    canRollup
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
