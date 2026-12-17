// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An Ask turn that drafts a stakeholder report (`propose_report`): the
 * `proposal` event the card renders, the create the card's Apply sends, and a
 * helper that opens the drawer and asks for it. Shared by the journey
 * (ask.spec.ts) and the card's screenshot baseline (screenshots.spec.ts).
 */

import { expect, type Locator, type Page } from '@playwright/test';
import { ok, type Backend } from '../backend';

/** The id the stubbed create returns: the card's link must point at it. */
export const CREATED_REPORT_ID = '7d3c9a52-1f7e-4c1b-9a43-2f0e8b6d5c11';

/** A recipient whose "name" is an address: the card must never print it. */
export const RECIPIENT_EMAIL_CANARY = 'lead.canary@example.test';

/** The drafted definition (api-core `ReportDefinitionDraft`). */
const REPORT_DRAFT = {
  name: 'Checkout monthly health',
  template: 'monthly_health',
  cadence: 'monthly',
  sections: ['needs_attention', 'dora', 'success_rate', 'failure_analysis'],
  scope: { kind: 'projects', projects: ['checkout', 'payments'] },
  recipientIds: ['rcp-1', 'rcp-2'],
};

/** Exactly what `buildReportDefinitionRequest(REPORT_DRAFT)` sends. */
export const REPORT_REQUEST = {
  name: 'Checkout monthly health',
  template: 'monthly_health',
  cadence: 'monthly',
  sections: ['needs_attention', 'dora', 'success_rate', 'failure_analysis'],
  scope: { kind: 'projects', projects: ['checkout', 'payments'] },
  recipients: ['rcp-1', 'rcp-2'],
  autoSend: false,
  aiProvider: null,
};

const REPORT_PROPOSAL = {
  kind: 'report',
  description: 'A monthly health report for checkout and payments, for the team leads.',
  provenance: { proposedBy: 'ask-agent' },
  refusedFields: [],
  draft: REPORT_DRAFT,
  recipients: [{ id: 'rcp-1', name: 'Dana Lead' }, { id: 'rcp-2', name: RECIPIENT_EMAIL_CANARY }],
  lockedSections: [],
  commit: { service: 'reporting', method: 'POST', path: '/reports/stakeholder/definitions', permission: 'reports:write' },
};

const TURN = [
  { type: 'tool-call', data: { toolName: 'propose_report' } },
  { type: 'proposal', data: REPORT_PROPOSAL, draftId: 'draft-report-1' },
  { type: 'token', data: 'Here is a draft. Review it, then create it.' },
  { type: 'done', data: { servedBy: { provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5' }, slotsCharged: 1 } },
];

/**
 * Open Ask on the dashboard, ask for the report, and return its card. The
 * create route is stubbed to return {@link CREATED_REPORT_ID}.
 */
export async function askForReport(page: Page, api: Backend): Promise<Locator> {
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: {} }));
  api.on('GET /api/ask-agent/availability', ok({ available: true }));
  api.on('POST /api/reports/stakeholder/definitions', ok({ definition: { id: CREATED_REPORT_ID, ...REPORT_REQUEST } }));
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
  await box.fill('Set up a monthly health report for checkout and payments for the leads');
  await box.press('Enter');
  const card = drawer.getByTestId('ask-proposal-card');
  await expect(card).toBeVisible();
  await expect(drawer.getByText('Here is a draft. Review it, then create it.', { exact: true })).toBeVisible();
  return card;
}
