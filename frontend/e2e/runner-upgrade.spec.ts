// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connectors (/dashboard/runners) against the stubbed backend:
 *  - one click: Upgrade steps up, POSTs `{}` with the step-up token, and the
 *    upgrade is followed stage by stage in a row under the connector until it
 *    succeeds and the version reads "Up to date";
 *  - the other controls: "available from" for a too-new release, the manual
 *    command without self-upgrade, a failed upgrade's copy with its command,
 *    and a parent's shared connector with no upgrade of its own;
 *  - a refused upgrade reads its code's copy;
 *  - Upgrade all: one step-up, one request for every one-click upgrade, each
 *    followed, a refused one listed with its reason;
 *  - `?connector=<id>` opens that connector's row; the old settings anchor
 *    redirects here, and the settings summary line links here;
 *  - at 390 px the page does not scroll sideways (the table does, inside its
 *    card), the actions stay reachable and a detail row fits the screen.
 */

import { test, expect } from '@playwright/test';
import { fakeJwt, ok, signedInPage } from './support/backend';
import { fitsWidth } from './support/layout';
import { CONNECTORS, RUNNER_PROD, connector, stubConnectors, upgrade } from './support/fixtures/runners';

const ROW = (page: import('@playwright/test').Page, label: string) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: new RegExp(`^${label}`) }) });

test('upgrade a connector with one click and follow it to the new version', async ({ page }) => {
  const api = await signedInPage(page);
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  const srv = stubConnectors(api);
  api.on(`POST /api/pipelines/runners/${RUNNER_PROD}/upgrade`, () => {
    srv.upgrades.set(RUNNER_PROD, upgrade({ status: 'running', stage: 'verifying' }));
    return { status: 202, json: { success: true, data: { ...upgrade(), reused: false } } };
  });

  await page.goto('/dashboard/runners');
  const prod = ROW(page, 'prod');
  await expect(prod.getByTestId('runner-version')).toHaveText(/6\.5\.24\s*→ 6\.5\.25 available/);
  await prod.getByRole('button', { name: 'Upgrade prod to 6.5.25' }).click();

  const stepUp = page.getByRole('dialog', { name: 'Upgrade prod to 6.5.25?' });
  await expect(stepUp).toBeVisible();
  await expect(stepUp.getByText(/Deploys through it pause until it finishes/)).toBeVisible();
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();

  await expect.poll(() => api.calls(`POST /api/pipelines/runners/${RUNNER_PROD}/upgrade`).length).toBe(1);
  const start = api.call(`POST /api/pipelines/runners/${RUNNER_PROD}/upgrade`);
  expect(start.json).toEqual({});
  expect(start.headers['x-step-up-token']).toBe('su-upgrade');
  await expect(stepUp).toBeHidden();

  // Followed in a row under the connector: the polled stage is the current step.
  const progress = page.getByTestId(`runner-upgrade-progress-${RUNNER_PROD}`);
  await expect(progress.getByRole('listitem').filter({ hasText: 'Verifying the release' })).toHaveAttribute('aria-current', 'step');
  await expect(progress.getByRole('listitem').filter({ hasText: 'Checking the release' })).not.toHaveAttribute('aria-current', 'step');
  await expect(prod.getByText(/Upgrading to/)).toBeVisible();

  // The build finishes: the next poll says so, and the list reads the new version.
  srv.own[0] = connector({ id: RUNNER_PROD, label: 'prod', version: '6.5.25', updateAvailable: false, upgradeInstructions: null,
    upgrade: upgrade({ status: 'succeeded', stage: 'done', finishedAt: '2026-12-08T10:08:00Z' }) });
  srv.upgrades.set(RUNNER_PROD, upgrade({ status: 'succeeded', stage: 'done', finishedAt: '2026-12-08T10:08:00Z' }));
  await expect(page.getByText('prod was upgraded to 6.5.25')).toBeVisible({ timeout: 10_000 });
  await expect(prod.getByTestId('runner-version')).toHaveText(/6\.5\.25\s*Up to date/);
  await expect(progress).toBeHidden();
  expect(api.pageErrors).toEqual([]);
});

test('each connector gets the control that fits it', async ({ page }) => {
  const api = await signedInPage(page);
  stubConnectors(api, { own: [CONNECTORS.legacy, CONNECTORS.fresh, CONNECTORS.failed], inherited: [CONNECTORS.shared] });
  await page.goto('/dashboard/runners');

  // Too new for one click: when it becomes available.
  await expect(ROW(page, 'fresh').getByText(/One-click upgrade available from/)).toBeVisible();
  await expect(ROW(page, 'fresh').getByRole('button', { name: /^Upgrade/ })).toHaveCount(0);

  // Set up without --self-upgrade: the command to run by hand.
  const howTo = ROW(page, 'legacy').getByRole('button', { name: 'How to upgrade legacy' });
  await howTo.click();
  await expect(howTo).toHaveAttribute('aria-expanded', 'true');
  const instructions = page.getByTestId(`runner-upgrade-instructions-${CONNECTORS.legacy.id}`);
  await expect(instructions).toContainText(`infra setup-account --region us-east-1 --account ${CONNECTORS.legacy.id}`);
  await expect(instructions).toContainText('set up without --self-upgrade');

  // A failed upgrade someone must fix in AWS: its copy and the command, no retry.
  await expect(ROW(page, 'stuck').getByText('Upgrade failed')).toBeVisible();
  await expect(ROW(page, 'stuck').getByRole('button', { name: /Try again/ })).toHaveCount(0);
  await ROW(page, 'stuck').getByRole('button', { name: 'Details of the failed upgrade of stuck' }).click();
  const failure = page.getByTestId(`runner-upgrade-failure-${CONNECTORS.failed.id}`);
  await expect(failure).toContainText('The new stack template changes resources an upgrade may not change.');
  await expect(failure).toContainText('--self-upgrade');

  // A parent's: upgraded by its owner; its row's only button opens its details.
  await expect(ROW(page, 'shared').getByText('Managed by Parent')).toBeVisible();
  await expect(ROW(page, 'shared').getByText('Upgraded by its owner')).toBeVisible();
  await expect(ROW(page, 'shared').getByRole('button')).toHaveCount(1);
  await expect(ROW(page, 'shared').getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  expect(api.pageErrors).toEqual([]);
});

test('a refused upgrade says why', async ({ page }) => {
  const api = await signedInPage(page);
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  stubConnectors(api);
  api.on(`POST /api/pipelines/runners/${RUNNER_PROD}/upgrade`, { status: 409, json: { success: false, statusCode: 409, message: 'busy', code: 'RUNNER_BUSY' } });
  await page.goto('/dashboard/runners');
  await ROW(page, 'prod').getByRole('button', { name: 'Upgrade prod to 6.5.25' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Upgrade prod to 6.5.25?' });
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText(/This account connector is busy\. A deploy, an undeploy or a repository read is running through it\./)).toBeVisible();
  expect(api.pageErrors).toEqual([]);
});

test('Upgrade all: one step-up starts every one-click upgrade, and lists the one refused', async ({ page }) => {
  const api = await signedInPage(page);
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  const qa = connector({ id: '9a9a9a9a-0000-4000-8000-000000000006', label: 'qa' });
  const edge = connector({ id: '9a9a9a9a-0000-4000-8000-000000000007', label: 'edge' });
  const srv = stubConnectors(api, { own: [CONNECTORS.prod, qa, edge, CONNECTORS.legacy] });
  api.on('POST /api/pipelines/runners/upgrades', () => {
    srv.upgrades.set(RUNNER_PROD, upgrade({ status: 'running', stage: 'verifying' }));
    srv.upgrades.set(qa.id, upgrade({ requestId: 'up-2', status: 'running', stage: 'verifying' }));
    return ok({ results: [
      { runnerId: RUNNER_PROD, ok: true, upgrade: { ...upgrade(), reused: false } },
      { runnerId: qa.id, ok: true, upgrade: { ...upgrade({ requestId: 'up-2' }), reused: false } },
      { runnerId: edge.id, ok: false, code: 'RUNNER_UPGRADE_RATE_LIMITED', message: 'At most 3 upgrades per hour.' },
    ] });
  });
  await page.goto('/dashboard/runners');
  await page.getByRole('button', { name: 'Upgrade all (3)' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Upgrade 3 connectors?' });
  await expect(stepUp.getByTestId('upgrade-all-list').getByRole('listitem')).toHaveCount(3);
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();

  await expect.poll(() => api.calls('POST /api/pipelines/runners/upgrades').length).toBe(1);
  const call = api.call('POST /api/pipelines/runners/upgrades');
  expect(call.headers['x-step-up-token']).toBe('su-upgrade');
  expect([...(call.json as { runnerIds: string[] }).runnerIds].sort()).toEqual([RUNNER_PROD, qa.id, edge.id].sort());
  await expect(page.getByTestId(`runner-upgrade-progress-${RUNNER_PROD}`)).toBeVisible();
  await expect(page.getByTestId(`runner-upgrade-progress-${qa.id}`)).toBeVisible();
  const failures = page.getByTestId('upgrade-all-failures');
  await expect(failures).toContainText('A connector could not start upgrading');
  await expect(failures.getByRole('listitem')).toHaveText([/^edge: /]);
  expect(api.pageErrors).toEqual([]);
});

test('?connector= opens that connector, the old settings anchor redirects here, and the settings line links here', async ({ page }) => {
  const api = await signedInPage(page);
  stubConnectors(api, { own: [CONNECTORS.prod, CONNECTORS.legacy] });
  await page.goto(`/dashboard/runners?connector=${CONNECTORS.legacy.id}`);
  await expect(page.getByTestId(`runner-${CONNECTORS.legacy.id}`)).toBeVisible();
  await expect(page.getByTestId(`runner-${RUNNER_PROD}`)).toHaveCount(0);

  await page.goto('/dashboard/settings?tab=organization&section=pipelines#pipeline-runners');
  await expect(page).toHaveURL(/\/dashboard\/runners$/);
  await expect(page.getByRole('heading', { name: 'Account connectors' })).toBeVisible();

  await page.goto('/dashboard/settings?tab=organization&section=pipelines');
  await expect(page.getByTestId('connectors-summary')).toContainText('2 connectors');
  await page.getByRole('link', { name: 'Manage connectors →' }).click();
  await expect(page).toHaveURL(/\/dashboard\/runners$/);
  expect(api.pageErrors).toEqual([]);
});

test('usable on a phone: the table scrolls inside its card and a detail row fits the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await signedInPage(page);
  stubConnectors(api, { own: [CONNECTORS.prod, CONNECTORS.legacy] });
  await page.goto('/dashboard/runners');
  await expect(ROW(page, 'prod').getByRole('button', { name: 'Upgrade prod to 6.5.25' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The phone drops the narrow columns.
  await expect(page.getByRole('columnheader', { name: 'Last delivery' })).toBeHidden();
  await ROW(page, 'legacy').getByRole('button', { name: 'How to upgrade legacy' }).click();
  await fitsWidth(page.getByTestId(`runner-upgrade-instructions-${CONNECTORS.legacy.id}`).locator('p').first(), 390);
  expect(api.pageErrors).toEqual([]);
});
