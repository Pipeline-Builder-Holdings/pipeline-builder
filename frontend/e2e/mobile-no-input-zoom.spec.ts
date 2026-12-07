// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * At phone width every text field, select and textarea is at least 16 px.
 * iOS Safari zooms the page in when one under 16 px takes focus, and stays
 * zoomed: the next dialog then opens with its padding, close button and
 * footer (Cancel / Run) off screen — a confirm that can't be answered.
 */

import { test, expect, type Page } from '@playwright/test';
import { OWNER, signedInPage } from './support/backend';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const ok = (data: unknown) => ({ json: { success: true, data } });

/** The visible fields a tap would focus, with their computed font size, under 16 px. */
async function smallFields(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const skip = new Set(['checkbox', 'radio', 'hidden', 'range', 'color', 'file', 'submit', 'button', 'reset', 'image']);
    return [...document.querySelectorAll<HTMLElement>('input, select, textarea')]
      .filter((el) => !(el instanceof HTMLInputElement && skip.has(el.type)))
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => [el, parseFloat(getComputedStyle(el).fontSize)] as const)
      .filter(([, size]) => size < 16)
      .map(([el, size]) => `${el.tagName.toLowerCase()}[${el.getAttribute('aria-label') ?? el.getAttribute('name') ?? el.id}] ${size}px`);
  });
}

test('no field on the pipelines page or in Create pipeline makes iOS zoom in', async ({ page }) => {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  await page.goto('/dashboard/pipelines');
  await page.getByRole('button', { name: 'Create pipeline' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  await expect(dialog.getByLabel('Git repository URL')).toBeVisible();
  expect(await smallFields(page)).toEqual([]);
});
