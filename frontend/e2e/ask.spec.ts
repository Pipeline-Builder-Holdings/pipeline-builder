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
 *    Create sends exactly the catalog-built body with the provenance header,
 *    then offers no second Create and links to the new report.
 *
 * The stream is answered by a dedicated route (registered after the stub, so
 * it wins): the shared stub answers JSON only, and the turn is Server-Sent Events.
 */

import { test, expect, type Page } from '@playwright/test';
import { OWNER, ok, signedInPage, type Backend } from './support/backend';
import { CREATED_REPORT_ID, RECIPIENT_EMAIL_CANARY, REPORT_REQUEST, askForReport } from './support/fixtures/ask-report';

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
  test('the report card renders, and Create sends the header and disables itself', async ({ page }) => {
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
    expect(calls[0]!.headers['x-pb-proposed-by']).toBe('ask-agent');
    expect(calls[0]!.json).toEqual(REPORT_REQUEST);
    expect(api.pageErrors).toEqual([]);
  });
});
