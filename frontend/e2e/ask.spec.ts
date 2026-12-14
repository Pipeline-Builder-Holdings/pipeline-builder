// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask drawer, end to end against the stubbed backend, on a desktop and a
 * 390×844 phone:
 *
 *  - a question gets a streamed answer, cited sources render one row per doc,
 *    and the in-app citation opens the Help page with that topic expanded;
 *  - with the platform model scheduled off, the drawer explains why, offers
 *    the help topics, and offers the reader's own key.
 *
 * The stream is answered by a dedicated route (registered after the stub, so
 * it wins): the shared stub answers JSON only, and the turn is Server-Sent Events.
 */

import { test, expect, type Page } from '@playwright/test';
import { OWNER, ok, signedInPage, type Backend } from './support/backend';

const LOCAL = { id: 'openai-compatible', name: 'Local model', models: [{ id: 'qwen2.5:7b-instruct', name: 'Qwen 2.5 7B Instruct' }] };

/** The turn's events: two chunks of one in-app doc, then the answer tokens. */
const ANSWER = [
  { type: 'sources', data: [
    { id: 'authentication.md#setting-up-sso', doc: 'authentication.md', title: 'Setting up SSO', url: 'docs/authentication#setting-up-sso' },
    { id: 'authentication.md#passwords', doc: 'authentication.md', title: 'Passwords', url: 'docs/authentication#passwords' },
  ] },
  { type: 'token', data: 'Open Settings, then ' },
  { type: 'token', data: 'Authentication, and add your identity provider.' },
  { type: 'done', data: { servedBy: { provider: 'openai-compatible', model: 'qwen2.5:7b-instruct' }, slotsCharged: 1 } },
];

const SCHEDULED_OFF = {
  available: false,
  reason: 'scheduled-off',
  message: "The Ask assistant's self-hosted model runs 07:45-17:00 EST, Monday to Friday and is switched off right now. It will be available again at 07:45 EST.",
  resumesAt: '07:45 EST',
};

async function openAsk(page: Page, availability: Record<string, unknown> = { available: true }): Promise<Backend> {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('GET /api/ask-agent/providers', ok({ providers: [LOCAL], default: { provider: 'openai-compatible', model: 'qwen2.5:7b-instruct', available: true } }));
  api.on('GET /api/ask-agent/availability', ok(availability));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: {} }));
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

    test('scheduled off: the notice, the help topics, and the own-key way out', async ({ page }) => {
      const api = await openAsk(page, SCHEDULED_OFF);
      const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });

      await expect(drawer.getByText(/switched off right now/)).toBeVisible();
      await expect(drawer.getByPlaceholder('Search help topics…')).toBeVisible();
      await expect(drawer.getByLabel('Ask a question')).toHaveCount(0);

      // The way out for a reader with their own vendor key: the agent, with the model settings open.
      await drawer.getByRole('button', { name: /use your own api key/i }).click();
      await expect(drawer.getByLabel('Provider')).toBeVisible();
      await expect(drawer.getByText(/switched off right now/)).toBeVisible();
      await expect(drawer.getByLabel('Ask a question')).toBeDisabled();
      expect(api.pageErrors).toEqual([]);
    });
  });
}
