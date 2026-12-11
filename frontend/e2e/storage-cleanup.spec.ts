// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Usage & billing → Storage & cleanup (`/dashboard/usage?tab=storage`): the
 * overview summarizes each cleanup tool and links to it — it deletes nothing
 * itself. As an org owner it shows storage against the quota with an estimate
 * after cleanup, team storage, old plugin versions, deleted items with their
 * purge countdown and attachments; a tool the viewer may not use (403) is not
 * shown, and one failing summary shows Retry without holding up the others.
 * An operator also sees toolchain cleanup and registry GC. The near-quota
 * banner links here, and the cards stack to one column on a phone.
 */

import { test, expect } from '@playwright/test';
import { SYSADMIN, ok, signedInPage } from './support/backend';
import { stubStorageCleanup } from './support/fixtures/storage';

const STORAGE = '/dashboard/usage?tab=storage';

test('an owner sees every summary they may read, each linking to its tool', async ({ page }) => {
  const api = await signedInPage(page);
  stubStorageCleanup(api);
  await page.goto(STORAGE);

  const tabs = page.getByRole('tablist', { name: 'Usage and billing sections' });
  await expect(tabs.getByRole('tab', { name: 'Storage & cleanup' })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name: 'Storage & cleanup' });

  const usage = panel.getByRole('region', { name: 'Storage used' });
  await expect(usage).toContainText('4.0 GB of 10 GB');
  await expect(usage.getByRole('meter', { name: 'Storage used' })).toHaveAttribute('aria-valuenow', '40');
  await expect(usage).toContainText('About 2.5 GB after cleanup');

  const teams = panel.getByRole('region', { name: 'Team storage' });
  await expect(teams.getByRole('button', { name: 'Open Payments' })).toBeEnabled();

  const versions = panel.getByRole('region', { name: 'Old plugin versions' });
  await expect(versions).toContainText('6 stale versions, 2 to delete');
  await expect(versions).toContainText('You can free 1.5 GB across 2 versions now.');
  await expect(versions.getByRole('link', { name: 'Review versions' })).toHaveAttribute('href', '/dashboard/usage?tab=quotas#storage-reclaim');
  await expect(versions.getByRole('link', { name: 'Change auto-tidy' })).toHaveAttribute('href', '/dashboard/settings?tab=organization&section=pipelines#plugin-tidy');

  const deleted = panel.getByRole('region', { name: 'Recently deleted' });
  await expect(deleted.getByRole('link', { name: 'Pipelines' })).toHaveAttribute('href', '/dashboard/pipelines?view=deleted');
  await expect(deleted).toContainText('The first is permanently deleted in 6 days.');
  await expect(deleted.getByRole('link', { name: 'Plugins' })).toHaveAttribute('href', '/dashboard/plugins?tab=mine&view=deleted');
  // A kind with nothing deleted is left out; one that could not be read says so.
  await expect(deleted.getByRole('link', { name: 'Templates' })).toHaveCount(0);
  await expect(deleted).toContainText("Messages: couldn't load");

  await expect(panel.getByRole('region', { name: 'Message attachments' })).toContainText('12 files · 48 MB');
  // Stakeholder reports refused (no feature): hidden, not an error.
  await expect(panel.getByRole('region', { name: 'Stakeholder reports' })).toHaveCount(0);
  // Operator-only tools are not shown to a tenant, nor read.
  await expect(panel.getByRole('region', { name: 'Toolchain releases' })).toHaveCount(0);
  await expect(panel.getByRole('region', { name: 'Registry garbage collection' })).toHaveCount(0);
  expect(api.calls('GET /api/admin/gc/status')).toHaveLength(0);
  expect(api.calls('GET /api/plugins/toolchain/cleanup')).toHaveLength(0);
  // Never the slow tidy preview on load.
  expect(api.calls('GET /api/plugins/tidy/preview')).toHaveLength(0);

  await expect(panel.getByRole('link', { name: 'Recent cleanup activity' })).toHaveAttribute('href', '/dashboard/audit?group=cleanup');
  expect(api.pageErrors).toEqual([]);
});

test('one failing summary shows Retry and the rest still load', async ({ page }) => {
  const api = await signedInPage(page);
  stubStorageCleanup(api);
  let fail = true;
  api.on('GET /api/messages/attachments/usage', () => (fail
    ? { status: 500, json: { success: false, message: 'Message service unavailable' } }
    : ok({ count: 1, bytes: 1024, deleted: { count: 0, bytes: 0 } })));
  await page.goto(STORAGE);

  const panel = page.getByRole('tabpanel', { name: 'Storage & cleanup' });
  const attachments = panel.getByRole('region', { name: 'Message attachments' });
  await expect(attachments.getByRole('button', { name: /retry/i })).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Recently deleted' }).getByRole('link', { name: 'Pipelines' })).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Storage used' })).toContainText('4.0 GB of 10 GB');

  fail = false;
  await attachments.getByRole('button', { name: /retry/i }).click();
  await expect(attachments).toContainText('1 file · 1.0 KB');
  expect(api.pageErrors).toEqual([]);
});

test('an operator also sees toolchain cleanup and the registry GC history', async ({ page }) => {
  const api = await signedInPage(page, SYSADMIN);
  stubStorageCleanup(api);
  await page.goto(STORAGE);

  const panel = page.getByRole('tabpanel', { name: 'Storage & cleanup' });
  const toolchain = panel.getByRole('region', { name: 'Toolchain releases' });
  await expect(toolchain).toContainText('2 releases eligible for cleanup');
  await expect(toolchain.getByRole('link', { name: 'Open Toolchain cleanup' })).toHaveAttribute('href', '/dashboard/toolchain?tab=cleanup');

  const gc = panel.getByRole('region', { name: 'Registry garbage collection' });
  await expect(gc).toContainText('Every 24 h, images older than 90 days are removed.');
  await expect(gc).toContainText('7 images deleted');
  await expect(gc).toContainText('3 images past retention in org-1/');
  await expect(gc.getByRole('link', { name: 'Open registry GC' })).toHaveAttribute('href', '/dashboard/registry?tool=gc');
  expect(api.pageErrors).toEqual([]);
});

test('the near-quota banner links to the overview when storage is short', async ({ page }) => {
  const api = await signedInPage(page);
  stubStorageCleanup(api);
  const GB = 1024 ** 3;
  api.on('GET /api/quota', ok({
    quota: {
      orgId: 'org-1', name: 'Acme', slug: 'acme', tier: 'pro', periodDays: 3,
      quotas: { storageBytes: { used: 9.5 * GB, limit: 10 * GB, remaining: 0.5 * GB, unlimited: false, resetAt: '2026-12-01T00:00:00Z', periodDays: 3 } },
    },
  }));
  await page.goto('/dashboard');
  await page.getByRole('link', { name: 'Free up storage' }).click();
  await expect(page).toHaveURL(/\/dashboard\/usage\?tab=storage/);
  await expect(page.getByRole('tab', { name: 'Storage & cleanup' })).toHaveAttribute('aria-selected', 'true');
  expect(api.pageErrors).toEqual([]);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the cards stack in one column', async ({ page }) => {
    const api = await signedInPage(page);
    stubStorageCleanup(api);
    await page.goto(STORAGE);
    const panel = page.getByRole('tabpanel', { name: 'Storage & cleanup' });
    const versions = panel.getByRole('region', { name: 'Old plugin versions' });
    const deleted = panel.getByRole('region', { name: 'Recently deleted' });
    await expect(deleted.getByRole('link', { name: 'Pipelines' })).toBeVisible();
    const a = (await versions.boundingBox())!;
    const b = (await deleted.boundingBox())!;
    expect(Math.round(a.x)).toBe(Math.round(b.x));
    expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
    expect(api.pageErrors).toEqual([]);
  });
});
