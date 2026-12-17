// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Deep links to one saved stakeholder report, and to one of its runs:
 *
 *   /dashboard/reports?tab=stakeholder&definition=<id>
 *   /dashboard/reports?tab=stakeholder&definition=<id>&run=<id>
 *
 * The Reports page reads both keys on load and on Back/Forward, and writes them
 * when a report or run is picked (StakeholderTab). The Ask card links here after
 * creating a report, and ask-agent's `LINK.report` / `LINK.reportRun` build the
 * same URLs, so these key names are a contract: change them in both places.
 */

/** The query key naming the open report definition. */
export const REPORT_DEFINITION_PARAM = 'definition';
/** The query key naming the open run (its review screen, where the PDF button is). */
export const REPORT_RUN_PARAM = 'run';

const REPORTS_STAKEHOLDER = '/dashboard/reports?tab=stakeholder';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A query value as a report or run id, or null. Ids are UUIDs only: anything
 * else in the URL (a hand-edited link, a stale name) is ignored, never fetched.
 */
export function reportIdParam(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' && UUID.test(raw) ? raw : null;
}

/** The Reports page with one report (and optionally one of its runs) open. */
export function reportDefinitionHref(definitionId: string, runId?: string): string {
  const run = runId ? `&${REPORT_RUN_PARAM}=${encodeURIComponent(runId)}` : '';
  return `${REPORTS_STAKEHOLDER}&${REPORT_DEFINITION_PARAM}=${encodeURIComponent(definitionId)}${run}`;
}

/** The Stakeholder tab of the Reports page, with nothing selected. */
export const REPORTS_STAKEHOLDER_HREF = REPORTS_STAKEHOLDER;
