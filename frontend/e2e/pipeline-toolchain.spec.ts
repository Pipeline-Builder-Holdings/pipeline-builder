// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Pipeline toolchain card in a real browser. What jsdom can't show: a
 * disabled <fieldset> disables every button inside it, so "Show N older
 * releases" must sit outside the locked radios to stay usable for a viewer who
 * can't change the default.
 */

import { test, expect } from '@playwright/test';
import { OWNER, signedInPage } from './support/backend';
import { TOOLCHAIN_SETTINGS_HREF, stubPipelineToolchain } from './support/fixtures/toolchain';

const READER = { ...OWNER, permissions: OWNER.permissions.filter((p) => p !== 'toolchain:manage') };

for (const [who, user, editable] of [['without Manage pipeline toolchain', READER, false], ['with it', OWNER, true]] as const) {
  test(`${who}: the older releases open, and the radios are ${editable ? 'enabled' : 'locked'}`, async ({ page }) => {
    const api = await signedInPage(page, user);
    stubPipelineToolchain(api);
    await page.goto(TOOLCHAIN_SETTINGS_HREF);
    const card = page.getByTestId('pipeline-toolchain');
    await expect(card.getByRole('radio', { name: 'Release 1.4.2' })).toBeVisible();
    await expect(card.getByRole('radio', { name: 'Release 1.3.0' })).toHaveCount(0);

    const toggle = page.getByRole('button', { name: 'Show 2 older releases' });
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(page.getByRole('button', { name: 'Hide older releases' })).toHaveAttribute('aria-expanded', 'true');
    const older = card.getByRole('radio', { name: 'Release 1.3.0' });
    await expect(older).toBeVisible();
    if (editable) await expect(older).toBeEnabled();
    else await expect(older).toBeDisabled();
    // A tenant org never gets the console links.
    await expect(page.getByRole('link', { name: /manage releases/i })).toHaveCount(0);
    expect(api.pageErrors).toEqual([]);
  });
}
