// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Phone-width layout checks, on what the browser lays out (so they hold on any
 * OS): an element fits the viewport, and nothing in a dialog scrolls sideways.
 */

import { expect, type Locator, type Page } from '@playwright/test';

/** The element's box is inside the viewport and its own content is not clipped. */
export async function fitsWidth(el: Locator, width: number): Promise<void> {
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  expect(box, 'element is laid out').not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  const clipped = await el.evaluate((node) => {
    const all = [node, ...node.querySelectorAll('*')] as HTMLElement[];
    return all.filter((n) => n.scrollWidth > n.clientWidth + 1 && !['auto', 'scroll'].includes(getComputedStyle(n).overflowX))
      .map((n) => `${n.tagName.toLowerCase()}: ${n.textContent?.trim().slice(0, 40)}`);
  });
  expect(clipped).toEqual([]);
}

/** Nothing in the page or the dialog scrolls sideways, and no element reaches past the right edge. */
export async function noHorizontalScroll(page: Page, dialog: Locator, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const overflowing = await dialog.evaluate((root, w) => {
    const all = [root, ...root.querySelectorAll('*')] as HTMLElement[];
    const scrollers = all.filter((n) => n.scrollWidth > n.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(n).overflowX)
      // A code / JSON block may scroll on its own; the layout around it may not.
      && !n.matches('pre, pre *, textarea, [data-allow-x-scroll], [data-allow-x-scroll] *'));
    const past = all.filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.right > w + 1 && !n.closest('pre, [data-allow-x-scroll]');
    });
    return [...scrollers, ...past].map((n) => `${n.tagName.toLowerCase()}.${String(n.className).slice(0, 60)}: ${n.textContent?.trim().slice(0, 40)}`);
  }, width);
  expect(overflowing).toEqual([]);
}
