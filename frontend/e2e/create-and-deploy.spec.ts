// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate → Create and deploy → registered, from the dashboard's Generate,
 * against the stubbed backend: the review asks for the Source connection (a
 * Git URL draft is always a CodeConnections source), shows the analyzed Branch,
 * and the automatic Check validates the draft as it will be created (and holds
 * Create until the connection is there); the generated draft's "Deploy with" resolves to
 * the org's only deploy-capable runner (read-only); Create and deploy creates
 * the pipeline, asks ONCE to confirm it's you, starts the deploy on that runner
 * (the step-up token, runner and region on the start), follows it in place and
 * reports it deployed and registered.
 */

import { test, expect } from '@playwright/test';
import { PIPELINE_ID, RUNNER_PROD, deploy } from './support/fixtures/deploys';
import { CONNECTION, stubGenerateCreateAndDeploy } from './support/fixtures/create-and-deploy';

test('generate from Git, create and deploy, and the pipeline ends deployed and registered', async ({ page }) => {
  const { api, srv } = await stubGenerateCreateAndDeploy(page);

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  // The review: the analyzed branch, the files read, and the source connection it needs.
  await expect(dialog.getByLabel('Branch')).toHaveValue('main');
  await expect(dialog.getByText('Read: package.json')).toBeVisible();
  await expect(dialog.getByRole('switch', { name: 'Run on push' })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByText('1 problem to fix before creating')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create only' })).toBeDisabled();
  await dialog.getByLabel(/Source connection/).fill(CONNECTION);
  await expect(dialog.getByText('Ready to create')).toBeVisible();
  expect(api.calls('POST /api/pipelines/validate').at(-1)!.json).toMatchObject({
    project: 'web', props: { synth: { source: { type: 'codestar', options: { connectionArn: CONNECTION, branch: 'main', trigger: 'AUTO' } } } },
  });
  const deployWith = dialog.getByTestId('deploy-with');
  await expect(deployWith.getByTestId('deploy-with-runner')).toHaveText('prod (us-east-1)');
  expect(api.call('GET /api/pipelines/deploy-targets').query.get('project')).toBe('web');
  // Create and deploy sits in the create split button's ▾ menu; Create only is its main action.
  await dialog.getByRole('button', { name: 'More create options' }).click();
  await dialog.getByRole('menuitem', { name: 'Create and deploy' }).click();

  await expect.poll(() => api.calls('POST /api/pipelines').length).toBe(1);
  expect(api.call('POST /api/pipelines').json).toMatchObject({
    project: 'web', organization: 'acme',
    props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO', connectionArn: CONNECTION } } } },
  });

  // ONE step-up: the deploy's own.
  const stepUp = page.getByRole('dialog', { name: 'Deploy to prod (us-east-1)?' });
  await expect(stepUp).toBeVisible();
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => api.calls(`POST ${srv.path}/deploys`).length).toBe(1);
  const start = api.call(`POST ${srv.path}/deploys`);
  expect(start.json).toEqual({ runnerId: RUNNER_PROD, region: 'us-east-1' });
  expect(start.headers['x-step-up-token']).toBe('su-deploy');

  // Progress in place, then deployed and registered.
  const created = page.getByRole('dialog', { name: 'Pipeline created' });
  const deploying = created.getByRole('region', { name: 'Deploying it' });
  await expect(deploying.getByTestId('deploy-progress')).toBeVisible();
  srv.deploys.set('rq-new', deploy({ requestId: 'rq-new', status: 'deployed', stage: 'done', acceptedAt: '2026-11-27T10:00:05Z', finishedAt: '2026-11-27T10:04:00Z' }));
  // The heading follows the deploy: the same section now reads "Deployed", with a link to the runs.
  const deployed = created.getByRole('region', { name: 'Deployed' });
  await expect(deployed.getByText('Deployed to prod (us-east-1).')).toBeVisible({ timeout: 30_000 });
  await expect(deployed.getByText(/deployed and registered/)).toBeVisible();
  await expect(deployed.getByRole('link', { name: /See its runs/ })).toHaveAttribute('href', `/dashboard/pipelines/${PIPELINE_ID}?tab=runs`);
  expect(api.calls('POST /api/auth/step-up')).toHaveLength(1);
  expect(api.pageErrors).toEqual([]);
});
