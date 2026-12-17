// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask drawer, end to end against the stubbed backend, on a desktop and a
 * 390×844 phone:
 *
 *  - a question gets a streamed answer, cited sources render one row per doc,
 *    and the in-app citation opens the Help page with that topic expanded;
 *  - with the Platform model scheduled off, the drawer explains why and offers
 *    the help topics only: Ask answers only with the Platform model, so no
 *    provider or key — not even the organization's saved one — opens it;
 *  - a drafted report renders as its card (no email address on it), and
 *    Create sends exactly the catalog-built body with the provenance headers,
 *    then offers no second Create and links to the new report;
 *  - a drafted install change commits to the route the draft names: a gated
 *    one files a change request, an ungated one PATCHes the install;
 *  - a drafted report change renders as a catalog-labelled diff (no email
 *    address, no ids), and Apply re-reads the report, then sends only the
 *    changed fields with the draft's `expectedUpdatedAt` and the provenance
 *    headers, and links to the report; a report changed since is refused, and
 *    a draft past its signed lifetime says it expired and turns Apply off.
 *
 * "The provenance headers" are always the pair: `X-PB-Proposed-By: ask-agent`
 * and `X-PB-Proposal-Token`, the token ask-agent signed beside the draft.
 *
 * The stream is answered by a dedicated route (registered after the stub, so
 * it wins): the shared stub answers JSON only, and the turn is Server-Sent Events.
 */

import { test, expect, type Page } from '@playwright/test';
import { OWNER, ok, signedInPage, type Backend } from './support/backend';
import { CREATED_REPORT_ID, RECIPIENT_EMAIL_CANARY, REPORT_REQUEST, askForReport } from './support/fixtures/ask-report';
import { E2E_PROPOSAL_TOKEN } from './support/fixtures/ask-proposal-token';
import {
  EDITED_REPORT_ID, EDITED_REPORT_ROUTE, EDIT_RECIPIENT_CANARY, REPORT_EDIT_REQUEST, askForReportEdit,
} from './support/fixtures/ask-report-edit';

/** The turn's events: two chunks of one in-app doc, then the answer tokens. */
const ANSWER = [
  { type: 'sources', data: [
    { id: 'authentication.md#setting-up-sso', doc: 'authentication.md', title: 'Setting up SSO', url: 'docs/authentication#setting-up-sso' },
    { id: 'authentication.md#passwords', doc: 'authentication.md', title: 'Passwords', url: 'docs/authentication#passwords' },
  ] },
  { type: 'token', data: 'Open Settings, then ' },
  { type: 'token', data: 'Authentication, and add your identity provider.' },
  { type: 'done', data: { servedBy: { provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5' }, slotsCharged: 1 } },
];

/** The proposer and its signed token: every commit of an Ask draft carries both. */
function expectProvenance(headers: Record<string, string>): void {
  expect(headers['x-pb-proposed-by']).toBe('ask-agent');
  expect(headers['x-pb-proposal-token']).toBe(E2E_PROPOSAL_TOKEN);
}

const OFF_MESSAGE = 'The platform model runs 07:45-17:00 EST, Monday to Friday and is switched off right now. It will be available again at 07:45 EST.';
const RESUMES_AT = '2099-01-02T12:45:00.000Z';
const SCHEDULED_OFF = { available: false, reason: 'scheduled-off', message: OFF_MESSAGE, resumesAt: RESUMES_AT };
const ASK_OFF_MESSAGE = 'Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00';
const ASK_SCHEDULED_OFF = { available: false, reason: 'ask-scheduled-off', message: ASK_OFF_MESSAGE, resumesAt: RESUMES_AT };

async function openAsk(page: Page, availability: Record<string, unknown> = { available: true }): Promise<Backend> {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  // An org key is saved: it never opens Ask (Ask answers only with the Platform model).
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  api.on('GET /api/ask-agent/availability', ok(availability));
  await page.route('**/api/ask-agent/agent/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: ANSWER.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  await page.goto('/dashboard');
  await page.getByRole('banner').getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Ask the platform assistant' })).toBeVisible();
  return api;
}

for (const viewport of [{ name: 'desktop', width: 1280, height: 800 }, { name: 'phone', width: 390, height: 844 }]) {
  test.describe(`Ask drawer (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('streams an answer, and a citation opens its Help topic expanded', async ({ page }) => {
      const api = await openAsk(page);
      const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });

      const box = drawer.getByLabel('Ask a question');
      await box.fill('How do I set up SSO?');
      await box.press('Enter');

      await expect(drawer.getByText('Open Settings, then Authentication, and add your identity provider.', { exact: true })).toBeVisible();
      // Two chunks of one doc: one row.
      const citation = drawer.getByRole('link', { name: 'Authentication & SSO' });
      await expect(citation).toHaveCount(1);
      await expect(citation).toHaveAttribute('href', '/dashboard/help#topic-authentication/setting-up-sso');
      // The composer stayed put and focused through the turn.
      await expect(box).toBeFocused();

      await citation.click();
      await expect(page).toHaveURL(/\/dashboard\/help#topic-authentication\/setting-up-sso$/);
      await expect(page.getByRole('dialog', { name: 'Ask the platform assistant' })).toHaveCount(0);
      const topic = page.locator('#topic-authentication').getByRole('button', { name: /Authentication & SSO/ });
      await expect(topic).toHaveAttribute('aria-expanded', 'true');
      await expect(topic).toBeInViewport();
      expect(api.pageErrors).toEqual([]);
    });

    test('scheduled off: the notice and the help topics, with no provider way out', async ({ page }) => {
      const api = await openAsk(page, SCHEDULED_OFF);
      const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });

      await expect(drawer.getByText(/switched off right now/)).toBeVisible();
      await expect(drawer.getByPlaceholder('Search help topics…')).toBeVisible();
      await expect(drawer.getByLabel('Ask a question')).toHaveCount(0);
      // Ask answers only with the Platform model: not even the org's saved key opens it.
      await expect(drawer.getByRole('button', { name: /Use an AI provider|Use your organization/ })).toHaveCount(0);
      await expect(drawer.getByLabel('Provider')).toHaveCount(0);
      expect(api.calls('POST /api/ask-agent/agent/stream')).toHaveLength(0);
      expect(api.pageErrors).toEqual([]);
    });

    test('Ask outside its own window: help topics with the message, and no way to ask', async ({ page }) => {
      const api = await openAsk(page, ASK_SCHEDULED_OFF);
      const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });

      await expect(drawer.getByText(ASK_OFF_MESSAGE)).toBeVisible();
      await expect(drawer.getByPlaceholder('Search help topics…')).toBeVisible();
      await expect(drawer.getByLabel('Ask a question')).toHaveCount(0);
      // No provider or key opens Ask outside its window — not even the org's saved one.
      await expect(drawer.getByRole('button', { name: 'Use an AI provider' })).toHaveCount(0);
      expect(api.calls('POST /api/ask-agent/agent/stream')).toHaveLength(0);
      expect(api.pageErrors).toEqual([]);
    });
  });
}

test.describe('Ask drafts a report', () => {
  test('the report card renders, and Create sends the provenance headers and disables itself', async ({ page }) => {
    const api = await signedInPage(page, { ...OWNER, features: ['ai_generation', 'stakeholder_reports'] });
    const card = await askForReport(page, api);

    await expect(card.getByText('Report', { exact: true })).toBeVisible();
    await expect(card.getByText('Monthly health', { exact: true })).toBeVisible();
    await expect(card.getByText('Selected projects: checkout, payments')).toBeVisible();
    await expect(card.getByTestId('ask-report-section-dora')).not.toContainText('locked');
    await expect(card.getByText(/Dana Lead/)).toBeVisible();
    await expect(card.getByText(/Auto-send off/)).toBeVisible();
    await expect(card.getByText(/AI summary off/)).toBeVisible();
    await expect(card.getByTestId('ask-report-delivery')).toContainText('emailed to 2 recipients');
    expect(await card.textContent()).not.toContain(RECIPIENT_EMAIL_CANARY);
    expect(await card.textContent()).not.toContain('@');

    const create = card.getByRole('button', { name: 'Create report' });
    await expect(create).toBeEnabled();
    await create.click();

    const link = card.getByRole('link', { name: /open the report/i });
    await expect(link).toHaveAttribute('href', `/dashboard/reports?tab=stakeholder&definition=${CREATED_REPORT_ID}`);
    // Created: there is no Create left to press a second time.
    await expect(card.getByRole('button', { name: 'Create report' })).toHaveCount(0);

    const calls = api.calls('POST /api/reports/stakeholder/definitions');
    expect(calls).toHaveLength(1);
    expectProvenance(calls[0]!.headers);
    expect(calls[0]!.json).toEqual(REPORT_REQUEST);
    expect(api.pageErrors).toEqual([]);
  });
});

/** An install-change draft, as `propose_install_change` emits it for each standing. */
function installChange(gated: boolean) {
  return {
    kind: 'install-change-request',
    id: 'inst-1',
    target: 'acme/scanner',
    provenance: { proposedBy: 'ask-agent' },
    refusedFields: [],
    changedFields: ['version'],
    changedPaths: ['version'],
    current: { version: '1.0.0' },
    proposed: { version: '1.4.2' },
    note: 'clears the scanner advisory',
    commit: gated
      ? { service: 'plugin', method: 'POST', path: '/plugins/installs/:id/change-requests', permission: 'plugins:install' }
      : { service: 'plugin', method: 'PATCH', path: '/plugins/installs/:id', permission: 'plugins:install' },
  };
}

test.describe('Ask drafts an install change', () => {
  for (const gated of [true, false]) {
    test(`${gated ? 'a gated change files a request' : 'an ungated change is applied directly'}, with the provenance headers`, async ({ page }) => {
      const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
      api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: {} }));
      api.on('GET /api/ask-agent/availability', ok({ available: true }));
      api.on('GET /api/plugins/installs', ok({ installs: [{ id: 'inst-1', pinnedVersion: '1.0.0', versionPolicy: 'minor' }], policy: {} }));
      // The plugin service's own answers: the queue refuses an ungated change.
      api.on('POST /api/plugins/installs/inst-1/change-requests', gated
        ? { status: 201, json: { success: true, data: { changeRequest: {} } } }
        : { status: 400, json: { success: false, code: 'VALIDATION_ERROR', message: 'This change needs no approval; apply it with PATCH.' } });
      api.on('PATCH /api/plugins/installs/inst-1', ok({ install: {} }));
      await page.route('**/api/ask-agent/agent/stream', (route) => route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: [
          { type: 'proposal', data: installChange(gated), draftId: 'draft-install-1', proposalToken: E2E_PROPOSAL_TOKEN },
          { type: 'done', data: { servedBy: { provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5' }, slotsCharged: 1 } },
        ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
      }));
      await page.goto('/dashboard');
      await page.getByRole('banner').getByRole('button', { name: 'Ask', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });
      const box = drawer.getByLabel('Ask a question');
      await box.fill('Upgrade the scanner to clear its advisory');
      await box.press('Enter');
      const card = drawer.getByTestId('ask-proposal-card');
      await expect(card).toBeVisible();

      await card.getByRole('button', { name: gated ? 'Request change' : 'Apply change' }).click();
      await expect(card.getByText(gated ? 'Requested — open installs' : 'Applied — open installs')).toBeVisible();

      const requests = api.calls('POST /api/plugins/installs/inst-1/change-requests');
      const patches = api.calls('PATCH /api/plugins/installs/inst-1');
      const [sent] = gated ? requests : patches;
      expect(gated ? patches : requests).toHaveLength(0);
      expect(gated ? requests : patches).toHaveLength(1);
      expectProvenance(sent!.headers);
      // A request carries the approver's note; a direct apply is the reviewed change alone.
      if (gated) expect(sent!.json).toMatchObject({ version: '1.4.2', note: expect.stringContaining('ask-agent') });
      else expect(sent!.json).toEqual({ version: '1.4.2' });
      expect(api.pageErrors).toEqual([]);
    });
  }
});

test.describe('Ask drafts a report change', () => {
  test('the diff card renders, and Apply sends only the changed fields with the token and the provenance headers', async ({ page }) => {
    const api = await signedInPage(page, { ...OWNER, features: ['ai_generation', 'stakeholder_reports'] });
    const card = await askForReportEdit(page, api);

    await expect(card.getByText('Proposed report change')).toBeVisible();
    await expect(card.getByTestId('ask-diff-cadence')).toContainText('Weekly');
    await expect(card.getByTestId('ask-diff-cadence')).toContainText('Monthly');
    const recipients = card.getByTestId('ask-diff-recipients');
    await expect(recipients).toContainText('Dana Lead');
    await expect(recipients).toContainText('No longer on the recipient list');
    await expect(recipients).toContainText('Unnamed recipient');
    // Only the changed fields are rows.
    await expect(card.getByTestId('ask-diff-name')).toHaveCount(0);
    await expect(card.getByTestId('ask-notices')).toContainText('Owned by another member');
    expect(await card.textContent()).not.toContain(EDIT_RECIPIENT_CANARY);
    expect(await card.textContent()).not.toContain('@');
    expect(await card.textContent()).not.toMatch(/rcp-\d/);

    await card.getByRole('button', { name: 'Apply change' }).click();
    const link = card.getByRole('link', { name: /open the report/i });
    await expect(link).toHaveAttribute('href', `/dashboard/reports?tab=stakeholder&definition=${EDITED_REPORT_ID}`);
    await expect(card.getByRole('button', { name: 'Apply change' })).toHaveCount(0);

    expect(api.calls(`GET ${EDITED_REPORT_ROUTE}`)).toHaveLength(1);
    const puts = api.calls(`PUT ${EDITED_REPORT_ROUTE}`);
    expect(puts).toHaveLength(1);
    expectProvenance(puts[0]!.headers);
    expect(puts[0]!.json).toEqual(REPORT_EDIT_REQUEST);
    expect(Object.keys(puts[0]!.json as object).sort()).toEqual(['cadence', 'expectedUpdatedAt', 'recipients']);
    expect(api.pageErrors).toEqual([]);
  });

  test('a report changed since the draft is refused, and nothing is linked', async ({ page }) => {
    const api = await signedInPage(page, { ...OWNER, features: ['ai_generation', 'stakeholder_reports'] });
    const card = await askForReportEdit(page, api, { stale: true });

    await card.getByRole('button', { name: 'Apply change' }).click();
    await expect(card.getByTestId('ask-stale')).toContainText('changed since the proposal was drafted, so nothing was applied');
    await expect(card.getByRole('link', { name: /open the report/i })).toHaveCount(0);
    expect(api.calls(`PUT ${EDITED_REPORT_ROUTE}`)).toHaveLength(1);
    expect(api.pageErrors).toEqual([]);
  });

  test('a draft past its signed lifetime says it expired, and Apply stays off', async ({ page }) => {
    const api = await signedInPage(page, { ...OWNER, features: ['ai_generation', 'stakeholder_reports'] });
    const card = await askForReportEdit(page, api, { expired: true });

    await card.getByRole('button', { name: 'Apply change' }).click();
    await expect(card.getByTestId('ask-expired')).toHaveText('This draft expired; ask again.');
    await expect(card.getByRole('button', { name: 'Apply change' })).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Dismiss' })).toBeEnabled();
    await expect(card.getByRole('link', { name: /open the report/i })).toHaveCount(0);
    // The one attempt carried the token the server refused; nothing was retried.
    const puts = api.calls(`PUT ${EDITED_REPORT_ROUTE}`);
    expect(puts).toHaveLength(1);
    expectProvenance(puts[0]!.headers);
    expect(api.pageErrors).toEqual([]);
  });
});
