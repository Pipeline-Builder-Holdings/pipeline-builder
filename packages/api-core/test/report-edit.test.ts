// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Editing a stakeholder report definition (report-catalog's edit helpers and the
 * update route's request schema): Ask's `propose_report_edit` and the browser's
 * Apply both read a definition with `readReportEditState`, commit
 * `buildReportDefinitionPatch(current, proposed)` and gate Apply on
 * `reportEditPermissions`. So the patch must carry only what changed, always parse
 * under the update route's schema, and never carry auto-send, the AI provider or
 * the owner.
 */

import { describe, it, expect } from '@jest/globals';
import type { z } from 'zod';

import { ASK_TOOLS } from '../src/types/ai-catalog.js';
import { ASK_PROPOSAL_PERMISSION } from '../src/types/ask-proposals.js';
import {
  REPORT_CADENCES,
  REPORT_EDIT_FIELDS,
  REPORT_SCOPE_KINDS,
  REPORT_SECTION_IDS,
  REPORT_TEMPLATES,
  REPORT_TEMPLATE_IDS,
  WEEK_STARTS,
  buildReportDefinitionPatch,
  readReportEditState,
  reportEditPermissions,
  type ReportEditState,
} from '../src/types/report-catalog.js';
import { reportDefinitionPatch, reportDefinitionUpdateRequest } from '../src/validation/report-definition-schemas.js';

/** A definition as GET /reports/stakeholder/definitions returns it. */
function stored(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'def-1',
    name: 'Weekly delivery',
    template: 'weekly_delivery',
    sections: ['success_rate', 'dora'],
    cadence: 'weekly',
    timezone: 'Europe/Berlin',
    weekStart: 'monday',
    scope: { kind: 'projects', projects: ['pay', 'checkout'] },
    recipients: ['rec-1', 'rec-2'],
    autoSend: false,
    aiProvider: 'anthropic',
    isActive: true,
    pausedReason: null,
    ownerId: 'user-lead',
    updatedAt: '2026-03-04T05:06:07.123Z',
    ...over,
  };
}

const state = (over: Record<string, unknown> = {}): ReportEditState => readReportEditState(stored(over))!;

describe('readReportEditState', () => {
  it('keeps the editable fields and autoSend, and drops the provider, the owner, the pause reason, ids and timestamps', () => {
    expect(state()).toEqual({
      name: 'Weekly delivery',
      template: 'weekly_delivery',
      cadence: 'weekly',
      sections: ['success_rate', 'dora'],
      scope: { kind: 'projects', projects: ['pay', 'checkout'] },
      recipients: ['rec-1', 'rec-2'],
      timezone: 'Europe/Berlin',
      weekStart: 'monday',
      isActive: true,
      autoSend: false,
    });
  });

  it('reads an org or rollup scope without projects', () => {
    expect(state({ scope: { kind: 'rollup', projects: ['x'] } }).scope).toEqual({ kind: 'rollup' });
  });

  it.each([
    ['not an object', null],
    ['a blank name', { name: '  ' }],
    ['an unknown template', { template: 'nope' }],
    ['an unknown cadence', { cadence: 'daily' }],
    ['no sections', { sections: [] }],
    ['an unknown section', { sections: ['top_committers'] }],
    ['a projects scope with no projects', { scope: { kind: 'projects' } }],
    ['a recipient that is not a string', { recipients: [7] }],
    ['an invalid timezone', { timezone: 'Mars/Olympus' }],
    ['a missing timezone', { timezone: undefined }],
    ['an unknown week start', { weekStart: 'friday' }],
    ['no isActive', { isActive: undefined }],
    ['no autoSend', { autoSend: undefined }],
  ])('is null for %s', (_label, over) => {
    expect(readReportEditState(over === null ? null : stored(over as Record<string, unknown>))).toBeNull();
  });
});

describe('buildReportDefinitionPatch', () => {
  it('a rename sends the name and nothing else: no recipients, no scope', () => {
    expect(buildReportDefinitionPatch(state(), { ...state(), name: '  Leads weekly ' })).toEqual({ name: 'Leads weekly' });
  });

  it('nothing changed sends nothing', () => {
    expect(buildReportDefinitionPatch(state(), state())).toEqual({});
  });

  it('a template change sends the sections too, so the reviewed list is the written one', () => {
    const current = state();
    const proposed = { ...current, template: 'monthly_health' as const, sections: [...REPORT_TEMPLATES.monthly_health.sections] };
    expect(buildReportDefinitionPatch(current, proposed)).toEqual({ template: 'monthly_health', sections: [...REPORT_TEMPLATES.monthly_health.sections] });
  });

  it('a template change with the same sections still sends them (the route would reset them otherwise)', () => {
    const current = state();
    expect(buildReportDefinitionPatch(current, { ...current, template: 'monthly_health' })).toEqual({ template: 'monthly_health', sections: ['success_rate', 'dora'] });
  });

  it('a section reorder is a change; a recipient or project reorder is not', () => {
    const current = state();
    expect(buildReportDefinitionPatch(current, { ...current, sections: ['dora', 'success_rate'] })).toEqual({ sections: ['dora', 'success_rate'] });
    expect(buildReportDefinitionPatch(current, { ...current, recipients: ['rec-2', 'rec-1'], scope: { kind: 'projects', projects: ['checkout', 'pay'] } })).toEqual({});
  });

  it('sends the recipient list whole when it changes, each id once', () => {
    const current = state();
    expect(buildReportDefinitionPatch(current, { ...current, recipients: ['rec-1', 'rec-3', 'rec-3'] })).toEqual({ recipients: ['rec-1', 'rec-3'] });
    expect(buildReportDefinitionPatch(current, { ...current, recipients: [] })).toEqual({ recipients: [] });
  });

  it('sends a scope change, with projects only for a projects scope', () => {
    const current = state();
    expect(buildReportDefinitionPatch(current, { ...current, scope: { kind: 'rollup' } })).toEqual({ scope: { kind: 'rollup' } });
    expect(buildReportDefinitionPatch(current, { ...current, scope: { kind: 'projects', projects: ['pay'] } })).toEqual({ scope: { kind: 'projects', projects: ['pay'] } });
  });

  it('sends a pause, a cadence, a timezone and a week start', () => {
    const current = state();
    expect(buildReportDefinitionPatch(current, { ...current, isActive: false, cadence: 'monthly', timezone: 'Asia/Tokyo', weekStart: 'sunday' }))
      .toEqual({ isActive: false, cadence: 'monthly', timezone: 'Asia/Tokyo', weekStart: 'sunday' });
  });

  it('never sends autoSend, an AI provider or an owner, whatever the proposed side carries', () => {
    const current = state();
    const proposed = { ...current, autoSend: true, aiProvider: 'openai', ownerId: 'someone-else' } as unknown as ReportEditState;
    expect(buildReportDefinitionPatch(current, proposed)).toEqual({});
  });

  it('only ever names an editable field', () => {
    const current = state();
    const proposed: ReportEditState = {
      name: 'x',
      template: 'quarterly_review',
      cadence: 'quarterly',
      sections: ['dora'],
      scope: { kind: 'org' },
      recipients: ['rec-9'],
      timezone: 'UTC',
      weekStart: 'sunday',
      isActive: false,
      autoSend: true,
    };
    const keys = Object.keys(buildReportDefinitionPatch(current, proposed));
    expect(keys.sort()).toEqual([...REPORT_EDIT_FIELDS].sort());
  });

  /** Apply sends exactly this object, so every shape an edit can take must pass the update route's schema. */
  it('every patch parses under the update route\'s schema (reportDefinitionPatch), and with a token under its request schema', () => {
    const current = state();
    const scopes: ReportEditState['scope'][] = REPORT_SCOPE_KINDS.map((kind) => (kind === 'projects' ? { kind, projects: ['pay', ' api '] } : { kind }));
    let checked = 0;
    for (const template of REPORT_TEMPLATE_IDS) {
      for (const cadence of REPORT_CADENCES) {
        for (const scope of scopes) {
          for (const weekStart of WEEK_STARTS) {
            for (const sections of [[], [...REPORT_TEMPLATES[template].sections], [...REPORT_SECTION_IDS].slice(0, 24)]) {
              for (const isActive of [true, false]) {
                const proposed: ReportEditState = {
                  ...current, name: `${template} ${cadence}`, template, cadence, scope, weekStart, sections, isActive, recipients: ['rec-1', 'rec-9'], timezone: 'UTC',
                };
                const body: z.input<typeof reportDefinitionPatch> = buildReportDefinitionPatch(current, proposed);
                const parsed = reportDefinitionPatch.safeParse(body);
                expect([template, cadence, scope.kind, parsed.success, parsed.success ? null : parsed.error.issues]).toEqual([template, cadence, scope.kind, true, null]);
                expect(reportDefinitionUpdateRequest.safeParse({ ...body, expectedUpdatedAt: '2026-03-04T05:06:07.123Z' }).success).toBe(true);
                checked++;
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('reportEditPermissions', () => {
  const org = state({ scope: { kind: 'org' } });
  const rollup = { ...org, scope: { kind: 'rollup' as const } };
  const autoSending = { ...org, autoSend: true };

  it.each([
    ['a rename', org, { ...org, name: 'x' }, ['reports:write']],
    ['moving to a rollup scope', org, rollup, ['reports:write', 'reports:rollup']],
    ['moving OFF a rollup scope', rollup, org, ['reports:write']],
    ['renaming a rollup report (no scope sent)', rollup, { ...rollup, name: 'x' }, ['reports:write']],
    ['recipients on a report that does not auto-send', org, { ...org, recipients: ['rec-9'] }, ['reports:write']],
    ['recipients on an auto-sending report', autoSending, { ...autoSending, recipients: ['rec-9'] }, ['reports:write', 'reports:publish']],
    ['a pause of an auto-sending report', autoSending, { ...autoSending, isActive: false }, ['reports:write']],
    ['recipients plus rollup on an auto-sending report', autoSending, { ...autoSending, scope: { kind: 'rollup' as const }, recipients: ['rec-9'] },
      ['reports:write', 'reports:rollup', 'reports:publish']],
  ])('%s', (_label, current, proposed, want) => {
    const changed = Object.keys(buildReportDefinitionPatch(current, proposed));
    expect(reportEditPermissions(current, proposed, changed)).toEqual(want);
  });
});

describe('reportDefinitionUpdateRequest', () => {
  it('accepts an expectedUpdatedAt with an offset, and none', () => {
    expect(reportDefinitionUpdateRequest.safeParse({ name: 'x', expectedUpdatedAt: '2026-03-04T05:06:07.123Z' }).success).toBe(true);
    expect(reportDefinitionUpdateRequest.safeParse({ name: 'x', expectedUpdatedAt: '2026-03-04T05:06:07.123+02:00' }).success).toBe(true);
    expect(reportDefinitionUpdateRequest.safeParse({ name: 'x' }).success).toBe(true);
  });

  it.each([
    ['a token that is not a timestamp', { expectedUpdatedAt: 'yesterday' }],
    ['an owner', { ownerId: 'someone-else' }],
  ])('refuses %s', (_label, body) => {
    expect(reportDefinitionUpdateRequest.safeParse(body).success).toBe(false);
  });

  it('the patch itself carries no token: it stays the data an edit draft is held to', () => {
    expect(reportDefinitionPatch.safeParse({ expectedUpdatedAt: '2026-03-04T05:06:07.123Z' }).success).toBe(false);
  });
});

describe('the report-edit proposal kind', () => {
  it('needs reports:write to apply, and propose_report_edit is a propose tool', () => {
    expect(ASK_PROPOSAL_PERMISSION['report-edit']).toBe('reports:write');
    expect(ASK_TOOLS.propose_report_edit.role).toBe('propose');
  });
});
