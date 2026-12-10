// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate → Create and deploy at phone width (390 px): every step of the
 * deploy stays on screen and reachable — the step-up that confirms it's you,
 * the progress with its Cancel deploy, and a failed deploy's explanation with
 * Retry and Change runner. Nothing in the created view scrolls sideways.
 * (The desktop flow, to deployed and registered: create-and-deploy.spec.ts.)
 */

import { test, expect } from '@playwright/test';
import { deploy } from './support/fixtures/deploys';
import { CONNECTION, stubGenerateCreateAndDeploy } from './support/fixtures/create-and-deploy';
import { fitsWidth, noHorizontalScroll } from './support/layout';

const WIDTH = 390;
test.use({ viewport: { width: WIDTH, height: 844 }, isMobile: true, hasTouch: true });

test('at 390 px: the step-up, the deploy progress with Cancel, and a failed deploy\'s buttons all fit', async ({ page }) => {
  const { api, srv } = await stubGenerateCreateAndDeploy(page);

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  await dialog.getByLabel(/Source connection/).fill(CONNECTION);
  await expect(dialog.getByText('Ready to create')).toBeVisible();
  await expect(dialog.getByTestId('deploy-with-runner')).toHaveText('prod (us-east-1)');
  await dialog.getByRole('button', { name: 'More create options' }).click();
  await dialog.getByRole('menuitem', { name: 'Create and deploy' }).click();

  // The step-up: its whole dialog, the password field and Confirm fit.
  const stepUp = page.getByRole('dialog', { name: 'Deploy to prod (us-east-1)?' });
  await expect(stepUp).toBeVisible();
  await fitsWidth(stepUp, WIDTH);
  await fitsWidth(stepUp.getByRole('button', { name: 'Confirm' }), WIDTH);
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => api.calls(`POST ${srv.path}/deploys`).length).toBe(1);

  // Progress, in place: on screen, and Cancel deploy reachable.
  const created = page.getByRole('dialog', { name: 'Pipeline created' });
  const progress = created.getByTestId('deploy-progress');
  await expect(progress).toBeVisible();
  await fitsWidth(progress, WIDTH);
  await fitsWidth(created.getByRole('button', { name: 'Cancel deploy' }), WIDTH);
  await noHorizontalScroll(page, created, WIDTH);

  // It fails: the explanation and both ways forward fit.
  srv.deploys.set('rq-new', deploy({
    requestId: 'rq-new', status: 'failed', stage: 'deploying', errorCode: 'CFN_DEPLOY_FAILED', failureClass: 'cloudformation', retryable: true,
    acceptedAt: '2026-11-27T10:00:05Z', finishedAt: '2026-11-27T10:03:00Z',
  }));
  const failure = created.getByTestId('deploy-failure');
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await fitsWidth(failure, WIDTH);
  await fitsWidth(created.getByRole('button', { name: 'Retry on prod' }), WIDTH);
  await fitsWidth(created.getByRole('button', { name: 'Change connector' }), WIDTH);
  await fitsWidth(created.getByRole('button', { name: 'Done' }), WIDTH);
  await noHorizontalScroll(page, created, WIDTH);
  expect(api.pageErrors).toEqual([]);
});
