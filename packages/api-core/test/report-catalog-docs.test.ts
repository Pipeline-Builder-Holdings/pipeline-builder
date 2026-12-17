// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The stakeholder-report docs restate api-core's report catalog: the template
 * table and the gated-section list in docs/stakeholder-reports.md, and the
 * create route's ids and limits in docs/api-reference.md. The catalog is the
 * one source the route, the Reports form, the CLI and Ask read, so a doc that
 * drifts from it tells a reader something no part of the product does.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import {
  REPORT_CADENCES,
  REPORT_DEFINITION_LIMITS,
  REPORT_SCOPE_KINDS,
  REPORT_SECTION_IDS,
  REPORT_SECTIONS,
  REPORT_SHARE_LINK_TTL_DAYS,
  REPORT_TEMPLATE_IDS,
  REPORT_TEMPLATES,
  WEEK_STARTS,
} from '../src/types/report-catalog.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf-8');

const STAKEHOLDER = read('docs/stakeholder-reports.md');
const API_REFERENCE = read('docs/api-reference.md');

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

describe('report catalog docs', () => {
  it('stakeholder-reports.md: the template table is REPORT_TEMPLATES (label, id, cadence, description)', () => {
    const rows = STAKEHOLDER.split('\n')
      .map((line) => /^\| (.+) \(`([a-z_]+)`\) \| ([a-z]+) \| (.+) \|$/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map(([, label, id, cadence, description]) => ({ id, label, cadence, description }));
    expect(rows).toEqual(REPORT_TEMPLATE_IDS.map((id) => ({
      id,
      label: REPORT_TEMPLATES[id].label,
      cadence: REPORT_TEMPLATES[id].cadence,
      description: REPORT_TEMPLATES[id].description,
    })));
  });

  it('stakeholder-reports.md: the gated-section list is the catalog\'s advanced_reporting sections, by label', () => {
    const gated = REPORT_SECTION_IDS.filter((id) => REPORT_SECTIONS[id].requiresFeature === 'advanced_reporting')
      .map((id) => REPORT_SECTIONS[id].label);
    // Every gated section needs advanced_reporting (the add-on stands in for exactly that one).
    expect(REPORT_SECTION_IDS.filter((id) => REPORT_SECTIONS[id].requiresFeature !== undefined)).toHaveLength(gated.length);
    const m = /The only gated sections are the (\w+) that need `advanced_reporting` on the dashboards: (.+?)\. Inside a report/.exec(STAKEHOLDER);
    expect(m).not.toBeNull();
    expect(m![1]).toBe(NUMBER_WORDS[gated.length]);
    expect(m![2].split('; ')).toEqual(gated);
  });

  it('api-reference.md: the POST /reports/stakeholder/definitions row states the catalog\'s ids and limits', () => {
    const row = API_REFERENCE.split('\n').find((l) => l.startsWith('| `POST` | `/reports/stakeholder/definitions` | Create'));
    expect(row).toBeDefined();
    const alt = (values: readonly string[], quote: string) => values.map((v) => `${quote}${v}${quote}`).join(' \\| ');
    const L = REPORT_DEFINITION_LIMITS;
    for (const expected of [
      `\`template\` ${alt(REPORT_TEMPLATE_IDS, '`')};`,
      `\`cadence\` ${alt(REPORT_CADENCES, '`')};`,
      `kind: ${alt(REPORT_SCOPE_KINDS, '\'')}`,
      `names 1-${L.projects} projects`,
      `\`sections\` 1-${L.sections} report-catalog section ids`,
      `\`weekStart\` ${alt(WEEK_STARTS, '`')}`,
      `\`recipients\` up to ${L.recipients} ids`,
    ]) {
      expect(row).toContain(expected);
    }
  });

  it('pipeline-manager.md: the CLI\'s --expires-days bound is the catalog\'s share-link maximum', () => {
    expect(read('docs/pipeline-manager.md').replace(/\s+/g, ' ')).toContain(`\`--expires-days\` 1-${REPORT_SHARE_LINK_TTL_DAYS.max})`);
  });
});
