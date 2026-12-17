// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An Ask turn that drafts a change to a stakeholder report
 * (`propose_report_edit`): the `proposal` event the card renders, the stored
 * definition the card re-reads before applying, the update body Apply must
 * send, and a helper that opens the drawer and asks for it. Shared by the
 * journey (ask.spec.ts) and the card's screenshot baseline (screenshots.spec.ts).
 */

import { expect, type Locator, type Page } from '@playwright/test';
import { REPORT_TEMPLATES, buildReportDefinitionPatch, type ReportEditState } from '@pipeline-builder/api-core/report-catalog';
import { ok, type Backend } from '../backend';
import { E2E_PROPOSAL_TOKEN, PROPOSAL_EXPIRED_RESPONSE } from './ask-proposal-token';

/** The definition being changed: the card's link and the PUT name it. */
export const EDITED_REPORT_ID = '3e8b5d71-2c4a-4f9e-8d6b-0a1c2e3f4b5d';

/** The `updatedAt` of the read the draft was made against; Apply sends it back. */
const EDIT_BASE_UPDATED_AT = '2026-11-20T09:15:00.123Z';

/** A recipient whose "name" is an address: the card must never print it. */
export const EDIT_RECIPIENT_CANARY = ['sam.ops', 'example.test'].join('@');

const CURRENT: ReportEditState = {
  name: 'Platform weekly',
  template: 'weekly_delivery',
  cadence: 'weekly',
  sections: [...REPORT_TEMPLATES.weekly_delivery.sections],
  scope: { kind: 'org' },
  recipients: ['rcp-1', 'rcp-2'],
  timezone: 'UTC',
  weekStart: 'monday',
  isActive: true,
  autoSend: false,
};

/** "Make it monthly, and send it to Sam instead of the removed address." */
const PROPOSED: ReportEditState = { ...CURRENT, cadence: 'monthly', recipients: ['rcp-1', 'rcp-3'] };

const PATCH = buildReportDefinitionPatch(CURRENT, PROPOSED);

/** The body Apply must send: the catalog's patch for the two sides, and the draft's token. */
export const REPORT_EDIT_REQUEST = { ...PATCH, expectedUpdatedAt: EDIT_BASE_UPDATED_AT };

const REPORT_EDIT_PROPOSAL = {
  kind: 'report-edit',
  id: EDITED_REPORT_ID,
  target: 'Platform weekly',
  description: 'Make the report monthly, and change who receives it.',
  provenance: { proposedBy: 'ask-agent' },
  refusedFields: [],
  changedFields: Object.keys(PATCH),
  current: CURRENT,
  proposed: PROPOSED,
  changedPaths: [],
  recipientNames: { 'rcp-1': 'Dana Lead', 'rcp-2': 'No longer on the recipient list', 'rcp-3': EDIT_RECIPIENT_CANARY },
  lockedSections: [],
  notices: [
    'Owned by another member; scheduled runs keep running as them.',
    '1 recipient is no longer on the recipient list, so it is dropped from the report.',
  ],
  baseUpdatedAt: EDIT_BASE_UPDATED_AT,
  commit: { service: 'reporting', method: 'PUT', path: '/reports/stakeholder/definitions/:id', permission: 'reports:write' },
};

/** The definition as the reporting API returns it (GET /definitions/:id). */
function stored(state: ReportEditState, updatedAt: string) {
  return {
    id: EDITED_REPORT_ID, ...state, aiProvider: null, pausedReason: null, ownerId: 'u-2',
    nextRunAt: null, lastRunAt: null, createdAt: '2026-10-01T00:00:00.000Z', updatedAt,
  };
}

const TURN = [
  { type: 'tool-call', data: { toolName: 'propose_report_edit' } },
  { type: 'proposal', data: REPORT_EDIT_PROPOSAL, draftId: 'draft-report-edit-1', proposalToken: E2E_PROPOSAL_TOKEN },
  { type: 'token', data: 'Here is the change. Review it, then apply it.' },
  { type: 'done', data: { servedBy: { provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5' }, slotsCharged: 1 } },
];

/** The definition's own route (GET re-read, PUT apply). */
export const EDITED_REPORT_ROUTE = `/api/reports/stakeholder/definitions/${EDITED_REPORT_ID}`;

/**
 * Open Ask on the dashboard, ask for the change, and return its card. The
 * re-read answers the draft's own baseline; the update answers 200 with the
 * proposed state, the server's 412 when `stale` (the report changed since), or
 * its 400 `PROPOSAL_EXPIRED` when `expired` (the draft outlived its token).
 */
export async function askForReportEdit(page: Page, api: Backend, opts: { stale?: boolean; expired?: boolean } = {}): Promise<Locator> {
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: {} }));
  api.on('GET /api/ask-agent/availability', ok({ available: true }));
  api.on(`GET ${EDITED_REPORT_ROUTE}`, ok({ definition: stored(CURRENT, EDIT_BASE_UPDATED_AT) }));
  api.on(`PUT ${EDITED_REPORT_ROUTE}`, opts.expired ? PROPOSAL_EXPIRED_RESPONSE
    : opts.stale
      ? { status: 412, json: { success: false, statusCode: 412, code: 'PRECONDITION_FAILED', message: 'The report changed since it was read.' } }
      : ok({ definition: stored(PROPOSED, '2026-11-20T09:20:00.000Z') }));
  await page.route('**/api/ask-agent/agent/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: TURN.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  await page.goto('/dashboard');
  await page.getByRole('banner').getByRole('button', { name: 'Ask', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });
  await expect(drawer).toBeVisible();
  const box = drawer.getByLabel('Ask a question');
  await box.fill('Make the platform weekly report monthly and send it to Sam');
  await box.press('Enter');
  const card = drawer.getByTestId('ask-proposal-card');
  await expect(card).toBeVisible();
  await expect(drawer.getByText('Here is the change. Review it, then apply it.', { exact: true })).toBeVisible();
  return card;
}
