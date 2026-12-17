// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The stakeholder-report catalog (`./report-catalog`): the metadata the reporting
 * service validates with, pipeline-data's section registry is keyed by, the Reports
 * page form reads, and Ask drafts from. One list, so this holds it to its own rules
 * and holds the request a draft becomes to the schema the create route parses with.
 */

import { describe, it, expect } from '@jest/globals';
import type { z } from 'zod';

import { ALL_FEATURE_FLAGS } from '../src/types/feature-flags.js';
import {
  REPORT_CADENCES,
  REPORT_CADENCE_LABELS,
  REPORT_DEFINITION_LIMITS,
  REPORT_PAUSE_REASONS,
  REPORT_PAUSE_REASON_LABELS,
  REPORT_RUN_STATUSES,
  REPORT_RUN_STATUS_LABELS,
  REPORT_SCOPE_KINDS,
  REPORT_SCOPE_KIND_LABELS,
  REPORT_SECTIONS,
  REPORT_SECTION_IDS,
  REPORT_TEMPLATES,
  REPORT_TEMPLATE_IDS,
  WEEK_STARTS,
  WEEK_START_LABELS,
  buildReportDefinitionRequest,
  isValidTimezone,
  lockedReportSections,
  REPORT_FEATURE_SUBSTITUTES,
  parseReportTimezone,
  parseWeekStart,
  type ReportDefinitionDraft,
} from '../src/types/report-catalog.js';
import { reportDefinitionBody } from '../src/validation/report-definition-schemas.js';

describe('the catalog holds together', () => {
  it('every template names only catalog sections, in a catalog cadence, within the section limit', () => {
    for (const id of REPORT_TEMPLATE_IDS) {
      const t = REPORT_TEMPLATES[id];
      expect([id, REPORT_CADENCES.includes(t.cadence)]).toEqual([id, true]);
      expect([id, t.sections.length > 0 && t.sections.length <= REPORT_DEFINITION_LIMITS.sections]).toEqual([id, true]);
      for (const s of t.sections) expect([id, s, REPORT_SECTION_IDS.includes(s)]).toEqual([id, s, true]);
      // A template lists a section once: a repeated panel is a mistake, not emphasis.
      expect([id, new Set(t.sections).size]).toEqual([id, t.sections.length]);
    }
  });

  it('the id tuples are exactly the keyed records\' keys, in order', () => {
    expect(Object.keys(REPORT_TEMPLATES)).toEqual([...REPORT_TEMPLATE_IDS]);
    expect(Object.keys(REPORT_SECTIONS)).toEqual([...REPORT_SECTION_IDS]);
    expect(Object.keys(REPORT_CADENCE_LABELS)).toEqual([...REPORT_CADENCES]);
    expect(Object.keys(REPORT_SCOPE_KIND_LABELS)).toEqual([...REPORT_SCOPE_KINDS]);
    expect(Object.keys(WEEK_START_LABELS)).toEqual([...WEEK_STARTS]);
    expect(Object.keys(REPORT_PAUSE_REASON_LABELS)).toEqual([...REPORT_PAUSE_REASONS]);
    expect(Object.keys(REPORT_RUN_STATUS_LABELS)).toEqual([...REPORT_RUN_STATUSES]);
  });

  it('pairs each template with the cadence it is designed for', () => {
    expect(REPORT_TEMPLATES.weekly_delivery.cadence).toBe('weekly');
    expect(REPORT_TEMPLATES.monthly_health.cadence).toBe('monthly');
    expect(REPORT_TEMPLATES.quarterly_review.cadence).toBe('quarterly');
  });

  it('keeps DORA out of the WEEKLY template', () => {
    expect(REPORT_TEMPLATES.weekly_delivery.sections).not.toContain('dora');
    expect(REPORT_TEMPLATES.monthly_health.sections).toContain('dora');
  });

  it('gives every section a manager-facing label and a description, never a metric name', () => {
    for (const id of REPORT_SECTION_IDS) {
      const s = REPORT_SECTIONS[id];
      expect([id, s.label.length > 0, s.description.length > 0]).toEqual([id, true, true]);
      expect([id, /_/.test(s.label)]).toEqual([id, false]);
    }
  });

  it('gates only on real feature flags, and gates DORA, environments, promotion and advanced security', () => {
    const gated = REPORT_SECTION_IDS.filter((id) => REPORT_SECTIONS[id].requiresFeature);
    for (const id of gated) {
      expect([id, ALL_FEATURE_FLAGS.includes(REPORT_SECTIONS[id].requiresFeature!)]).toEqual([id, true]);
    }
    expect(gated.sort()).toEqual(['compliance_trend', 'dora', 'dora_trend', 'environments', 'promotion', 'vulnerability_exposure']);
    expect(REPORT_SECTIONS.success_rate.requiresFeature).toBeUndefined();
  });

  it('labels every template, cadence, scope kind, week start, pause reason and run status', () => {
    for (const label of [
      ...REPORT_TEMPLATE_IDS.map((id) => REPORT_TEMPLATES[id].label),
      ...REPORT_TEMPLATE_IDS.map((id) => REPORT_TEMPLATES[id].description),
      ...Object.values(REPORT_CADENCE_LABELS),
      ...Object.values(REPORT_SCOPE_KIND_LABELS),
      ...Object.values(WEEK_START_LABELS),
      ...Object.values(REPORT_PAUSE_REASON_LABELS),
      ...Object.values(REPORT_RUN_STATUS_LABELS),
    ]) {
      expect(label.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('lockedReportSections', () => {
  it('names the sections whose feature the org lacks, in draft order', () => {
    const has = () => false;
    expect(lockedReportSections(['success_rate', 'dora', 'promotion', 'errors'], has)).toEqual(['dora', 'promotion']);
  });

  it('locks nothing when the org holds the feature', () => {
    expect(lockedReportSections(REPORT_TEMPLATES.monthly_health.sections, () => true)).toEqual([]);
  });

  it('the Stakeholder Reports add-on carries the Advanced Reporting sections, as composition does', () => {
    const addOnOnly = (f: string) => f === 'stakeholder_reports';
    for (const id of REPORT_TEMPLATE_IDS) {
      expect([id, lockedReportSections(REPORT_TEMPLATES[id].sections, addOnOnly)]).toEqual([id, []]);
    }
    expect(lockedReportSections(['dora', 'compliance_trend'], addOnOnly)).toEqual([]);
  });

  it('the substitution is one-way: Advanced Reporting does not stand in for the add-on', () => {
    expect(REPORT_FEATURE_SUBSTITUTES).toEqual({ advanced_reporting: ['stakeholder_reports'] });
  });
});

/**
 * Every time-bucketed report takes a timezone; bucketing in the database session's
 * timezone meant a US team's "Monday" report cut off Sunday evening. The value is
 * validated before it reaches `AT TIME ZONE`.
 */
describe('isValidTimezone', () => {
  it('accepts IANA names', () => {
    for (const tz of ['UTC', 'America/Chicago', 'Europe/London', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires']) {
      expect([tz, isValidTimezone(tz)]).toEqual([tz, true]);
    }
  });

  it('rejects a bare UTC offset, which has no DST rules', () => {
    for (const tz of ['+05:00', '-0600', 'UTC+2']) {
      expect([tz, isValidTimezone(tz)]).toEqual([tz, false]);
    }
  });

  it('rejects junk and injection-shaped input', () => {
    for (const tz of ['', 'Not/AZone', "UTC'; DROP TABLE x--", '../etc/passwd', 'America/Chicago;']) {
      expect([tz, isValidTimezone(tz)]).toEqual([tz, false]);
    }
  });
});

describe('parseReportTimezone', () => {
  it('takes tz from the query', () => {
    expect(parseReportTimezone({ tz: 'America/Chicago' })).toBe('America/Chicago');
  });

  it('accepts the `timezone` spelling too', () => {
    expect(parseReportTimezone({ timezone: 'Europe/Berlin' })).toBe('Europe/Berlin');
  });

  it('falls back to the org default, then UTC', () => {
    expect(parseReportTimezone({}, 'America/Denver')).toBe('America/Denver');
    expect(parseReportTimezone({})).toBe('UTC');
  });

  it('prefers an explicit query value over the org default', () => {
    expect(parseReportTimezone({ tz: 'Asia/Tokyo' }, 'America/Denver')).toBe('Asia/Tokyo');
  });

  it('returns an error naming the field for an invalid zone', () => {
    const result = parseReportTimezone({ tz: 'Mars/Olympus' });
    expect(typeof result).toBe('object');
    expect((result as { error: string }).error).toContain('IANA');
  });

  it('ignores a non-string query value rather than coercing it', () => {
    // Express's parser yields string[] for repeated keys; coercing would build
    // `America/Chicago,UTC` and fail deep in Postgres instead of at the route.
    expect(parseReportTimezone({ tz: ['America/Chicago', 'UTC'] })).toBe('UTC');
  });
});

describe('parseWeekStart', () => {
  it('defaults to monday, matching Postgres DATE_TRUNC', () => {
    expect(parseWeekStart({})).toBe('monday');
  });

  it('accepts sunday, and the org default', () => {
    expect(parseWeekStart({ weekStart: 'sunday' })).toBe('sunday');
    expect(parseWeekStart({}, 'sunday')).toBe('sunday');
  });

  it('rejects anything else', () => {
    const result = parseWeekStart({ weekStart: 'tuesday' });
    expect(typeof result).toBe('object');
    expect((result as { error: string }).error).toContain('monday');
  });

  it('exposes exactly the two supported starts', () => {
    expect(WEEK_STARTS).toEqual(['monday', 'sunday']);
  });
});

describe('buildReportDefinitionRequest', () => {
  const draft = (over: Partial<ReportDefinitionDraft> = {}): ReportDefinitionDraft => ({
    name: 'Checkout health',
    template: 'monthly_health',
    cadence: 'monthly',
    sections: ['dora', 'success_rate'],
    scope: { kind: 'org' },
    recipientIds: [],
    ...over,
  });

  it('never arms auto-send and never names an AI provider (decisions 2 and 4)', () => {
    const req = buildReportDefinitionRequest(draft());
    expect(req.autoSend).toBe(false);
    expect(req.aiProvider).toBeNull();
  });

  it('leaves the timezone and week start OUT when the draft has none, so the org default applies', () => {
    const req = buildReportDefinitionRequest(draft());
    expect('timezone' in req).toBe(false);
    expect('weekStart' in req).toBe(false);
    expect(buildReportDefinitionRequest(draft({ timezone: 'Europe/Berlin', weekStart: 'sunday' })))
      .toMatchObject({ timezone: 'Europe/Berlin', weekStart: 'sunday' });
  });

  it('sends projects only for a projects scope, de-duplicated', () => {
    expect(buildReportDefinitionRequest(draft({ scope: { kind: 'projects', projects: ['pay', 'checkout', 'pay'] } })).scope)
      .toEqual({ kind: 'projects', projects: ['pay', 'checkout'] });
    expect(buildReportDefinitionRequest(draft({ scope: { kind: 'rollup', projects: ['pay'] } })).scope).toEqual({ kind: 'rollup' });
  });

  it('falls back to the template\'s own sections when the draft names none', () => {
    expect(buildReportDefinitionRequest(draft({ sections: [] })).sections).toEqual([...REPORT_TEMPLATES.monthly_health.sections]);
  });

  it('trims the name and copies the recipient ids', () => {
    const req = buildReportDefinitionRequest(draft({ name: '  Leads  ', recipientIds: ['rec-1', 'rec-2'] }));
    expect(req.name).toBe('Leads');
    expect(req.recipients).toEqual(['rec-1', 'rec-2']);
  });

  /** The card commits exactly this object, so every shape a draft can take must pass the server's schema. */
  it('every draft shape parses under the create route\'s schema', () => {
    const scopes: ReportDefinitionDraft['scope'][] = [{ kind: 'org' }, { kind: 'rollup' }, { kind: 'projects', projects: ['pay'] }];
    for (const template of REPORT_TEMPLATE_IDS) {
      for (const cadence of REPORT_CADENCES) {
        for (const scope of scopes) {
          for (const extra of [{}, { timezone: 'America/Chicago', weekStart: 'sunday' as const }]) {
            for (const sections of [[], [...REPORT_TEMPLATES[template].sections], [...REPORT_SECTION_IDS].slice(0, REPORT_DEFINITION_LIMITS.sections)]) {
              const body: z.input<typeof reportDefinitionBody> = buildReportDefinitionRequest(draft({
                template, cadence, scope, sections, recipientIds: ['rec-1'], ...extra,
              }));
              const parsed = reportDefinitionBody.safeParse(body);
              expect([template, cadence, scope.kind, parsed.success, parsed.success ? null : parsed.error.issues]).toEqual([template, cadence, scope.kind, true, null]);
            }
          }
        }
      }
    }
  });
});

describe('reportDefinitionBody', () => {
  const body = { name: 'Weekly', template: 'weekly_delivery', cadence: 'weekly', scope: { kind: 'org' } };

  it('accepts the minimal body', () => {
    expect(reportDefinitionBody.safeParse(body).success).toBe(true);
  });

  it.each([
    ['an unknown section', { sections: ['top_committers'] }],
    ['an invalid timezone', { timezone: 'Mars/Olympus' }],
    ['a bare offset timezone', { timezone: '+05:00' }],
    ['a projects scope with no projects', { scope: { kind: 'projects' } }],
    ['an unknown week start', { weekStart: 'tuesday' }],
    ['an owner id', { ownerId: 'someone-else' }],
    ['too many sections', { sections: Array.from({ length: REPORT_DEFINITION_LIMITS.sections + 1 }, () => 'success_rate') }],
  ])('refuses %s', (_label, over) => {
    expect(reportDefinitionBody.safeParse({ ...body, ...over }).success).toBe(false);
  });
});
