// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform → Runner fleet (/dashboard/admin/runners), as the system org's
 * operator, against the stubbed backend: fleet totals, each connector's
 * version against its org's target, health and latest upgrade, the filter
 * sent to the server, org links, and paging.
 */

import { test, expect } from '@playwright/test';
import { SYSADMIN, signedInPage } from './support/backend';
import { FLEET, fleetRow, stubFleet } from './support/fixtures/runners';

test('the fleet: totals, rows, filters and org links', async ({ page }) => {
  const api = await signedInPage(page, SYSADMIN);
  stubFleet(api);
  await page.goto('/dashboard/admin/runners');

  const tiles = page.getByTestId('runner-fleet-summary');
  await expect(tiles.getByText('Connectors').locator('xpath=preceding-sibling::p')).toHaveText('3');
  await expect(tiles.getByText('Outdated').locator('xpath=preceding-sibling::p')).toHaveText('2');

  const row = (label: string) => page.getByRole('row').filter({ hasText: label });
  await expect(row('acme-prod').getByTestId('runner-version')).toHaveText(/6\.5\.24\s*→ 6\.5\.25 available/);
  await expect(row('globex-edge').getByText('Unreachable')).toBeVisible();
  await expect(row('globex-edge').getByText('Upgrade failed')).toBeVisible();
  await expect(row('initech-ci').getByText('Upgrading to 6.5.25')).toBeVisible();
  await expect(row('acme-prod').getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/dashboard/admin/orgs/org-a');
  // Never a function URL or an account id.
  await expect(page.getByText(/lambda-url|111111111111/)).toHaveCount(0);

  const filter = page.getByLabel('Filter connectors');
  await filter.selectOption({ label: 'Upgrade failed' });
  await expect(row('acme-prod')).toHaveCount(0);
  await expect(row('globex-edge')).toBeVisible();
  expect(api.calls('GET /api/pipelines/admin/runners').at(-1)!.query.get('upgrade')).toBe('failed');

  await filter.selectOption({ label: 'Outdated' });
  await expect(row('initech-ci')).toHaveCount(0);
  expect(api.calls('GET /api/pipelines/admin/runners').at(-1)!.query.get('outdated')).toBe('true');

  await filter.selectOption({ label: 'Unreachable' });
  await expect(row('acme-prod')).toHaveCount(0);
  expect(api.calls('GET /api/pipelines/admin/runners').at(-1)!.query.get('health')).toBe('unreachable');
  expect(api.pageErrors).toEqual([]);
});

test('pages through a large fleet', async ({ page }) => {
  const api = await signedInPage(page, SYSADMIN);
  stubFleet(api, [...FLEET, ...Array.from({ length: 60 }, (_, i) => fleetRow({ id: `x${i}`, label: `bulk-${i}` }))]);
  await page.goto('/dashboard/admin/runners');
  await expect(page.getByText('1–50 of 63')).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('51–63 of 63')).toBeVisible();
  expect(api.calls('GET /api/pipelines/admin/runners').at(-1)!.query.get('offset')).toBe('50');
  expect(api.pageErrors).toEqual([]);
});
