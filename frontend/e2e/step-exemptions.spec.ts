// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemptions (the break-glass for a failing security step), against
 * the stubbed backend:
 *  - request: the pipeline's Plugin security tab offers only its security
 *    steps, sends step / reason / days, and the request waits for approval;
 *    approving your own is refused in words (the two-person rule);
 *  - approve: the Compliance queue lists another member's request, Approve
 *    goes through the password step-up and the review carries its token; the
 *    pipeline then shows the step "Exempt until …" on its Overview and in the
 *    steps table;
 *  - revoke: an active exemption is revoked after confirming, and the badge
 *    goes.
 */

import { test, expect } from '@playwright/test';
import { fakeJwt, ok, signedInPage } from './support/backend';
import { PIPELINE_ID, STEP_UP_TOKEN, exemption, stubStepExemptions } from './support/fixtures/step-exemptions';

/** Approving runs behind a two-factor session. */
const signedInWithMfa = async (page: Parameters<typeof signedInPage>[0]) => {
  const api = await signedInPage(page);
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  return api;
};

test('request an exemption for a security step; approving your own is refused', async ({ page }) => {
  const api = await signedInWithMfa(page);
  const srv = stubStepExemptions(api);
  srv.routes('se-1');

  await page.goto(`/dashboard/pipelines/${PIPELINE_ID}?tab=security`);
  const panel = page.getByTestId('step-exemptions-panel');
  await expect(panel.getByText(/No exemptions\./)).toBeVisible();
  await page.getByRole('button', { name: 'Request exemption' }).click();

  const dialog = page.getByRole('dialog', { name: 'Request a scan-step exemption' });
  const stepSelect = dialog.getByLabel('Step');
  // Only the two security steps (the lint step's plugin is not a security plugin).
  await expect(stepSelect.locator('option')).toHaveText(['Choose a security step…', 'build/trivy — acme/trivy@1.4.0', 'build/grype — grype@0.80.0']);
  await stepSelect.selectOption('build/trivy');
  await dialog.getByLabel('Reason').fill('CVE-2026-1234 has no fixed version; vendor patch due next week');
  await dialog.getByLabel('Days').fill('5');
  await dialog.getByRole('button', { name: 'Request exemption' }).click();

  await expect(dialog).toBeHidden();
  expect(api.call(`POST ${srv.path}/step-exemptions`).json).toEqual({
    stepKey: 'build/trivy', reason: 'CVE-2026-1234 has no fixed version; vendor patch due next week', days: 5,
  });
  await expect(page.getByText('Exemption requested for build/trivy. It applies once someone else approves it.')).toBeVisible();
  const waiting = panel.getByRole('region', { name: 'Pending exemption requests' });
  const row = waiting.getByTestId('step-exemption-se-1');
  await expect(row).toContainText('Requested by you');
  await expect(row.getByRole('button', { name: 'Withdraw' })).toBeVisible();
  await expect(page.getByTestId('security-step-build/trivy').getByText('Exemption pending')).toBeVisible();

  // The requester can't be the approver.
  await row.getByRole('button', { name: 'Approve' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Approve the exemption for build/trivy?' });
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();
  await expect(panel.getByText(/You requested this exemption, so someone else with compliance approval rights must approve it/)).toBeVisible();
  expect(api.call(`PUT ${srv.path}/step-exemptions/se-1/review`).headers['x-step-up-token']).toBe(STEP_UP_TOKEN);
  expect(srv.store[0]?.status).toBe('pending');
  expect(api.pageErrors).toEqual([]);
});

test("approve another member's request from the Compliance queue with a step-up", async ({ page }) => {
  const api = await signedInWithMfa(page);
  const srv = stubStepExemptions(api, [exemption({ id: 'se-9', stepKey: 'build/trivy' })]);
  srv.routes('se-9');

  await page.goto('/dashboard/compliance?view=step-exemptions');
  const queue = page.getByTestId('step-exemption-queue');
  const row = queue.getByTestId('queue-exemption-se-9');
  await expect(row.getByRole('link', { name: 'acme-web-pipeline' })).toHaveAttribute('href', `/dashboard/pipelines/${PIPELINE_ID}?tab=security`);
  await expect(row).toContainText('build/trivy');
  await row.getByRole('button', { name: 'Approve' }).click();

  const stepUp = page.getByRole('dialog', { name: 'Approve the exemption for build/trivy?' });
  await expect(stepUp).toContainText('Approve the scan-step exemption for build/trivy on acme-web-pipeline');
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();

  await expect(stepUp).toBeHidden();
  const review = api.call(`PUT ${srv.path}/step-exemptions/se-9/review`);
  expect(review.json).toEqual({ decision: 'approved' });
  expect(review.headers['x-step-up-token']).toBe(STEP_UP_TOKEN);
  await expect(page.getByText('Exemption for build/trivy on acme-web-pipeline approved')).toBeVisible();
  await expect(queue.getByText('No scan-step exemption requests are waiting for a decision.')).toBeVisible();

  await queue.getByRole('button', { name: 'Active' }).click();
  await expect(queue.getByTestId('queue-exemption-se-9')).toContainText('Exempt until');

  // The pipeline says so too: on its Overview and in the steps table.
  await page.goto(`/dashboard/pipelines/${PIPELINE_ID}`);
  const notice = page.getByTestId('step-exemptions-notice');
  await expect(notice.getByTestId('step-exemption-badge-build/trivy')).toContainText('Exempt until');
  await notice.getByRole('button', { name: 'Manage' }).click();
  await expect(page.getByTestId('security-step-build/trivy').getByText(/^Exempt until /)).toBeVisible();
  expect(api.pageErrors).toEqual([]);
});

test('revoke an active exemption', async ({ page }) => {
  const api = await signedInWithMfa(page);
  const srv = stubStepExemptions(api, [exemption({
    id: 'se-5', stepKey: 'build/grype', plugin: 'grype', pluginName: 'grype', pluginVersion: '0.80.0',
    status: 'approved', active: true, decidedBy: 'u-1', decidedAt: new Date().toISOString(), approval: 'two_person',
  })]);
  srv.routes('se-5');

  await page.goto(`/dashboard/pipelines/${PIPELINE_ID}?tab=security`);
  await expect(page.getByTestId('security-step-build/grype').getByText(/^Exempt until /)).toBeVisible();
  const active = page.getByRole('region', { name: 'Active exemptions' }).getByTestId('step-exemption-se-5');
  await active.getByRole('button', { name: 'Revoke' }).click();

  const confirm = page.getByRole('dialog', { name: 'Revoke the exemption for build/grype?' });
  await expect(confirm).toContainText('From the next synth or run, a failing grype scan in build/grype stops the pipeline again.');
  await confirm.getByRole('button', { name: 'Revoke exemption' }).click();

  await expect(confirm).toBeHidden();
  expect(api.calls(`DELETE ${srv.path}/step-exemptions/se-5`)).toHaveLength(1);
  await expect(page.getByText('Exemption for build/grype revoked')).toBeVisible();
  await expect(page.getByTestId('security-step-build/grype').getByText(/Exempt until/)).toHaveCount(0);
  const history = page.getByTestId('step-exemption-history');
  await expect(history).toContainText('History (1)');
  await history.locator('summary').click();
  await expect(history.getByTestId('step-exemption-se-5')).toContainText('Revoked');
  expect(api.pageErrors).toEqual([]);
});
