// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline page at phone width (390 and 320 px): nothing is cut off. The
 * "Not deployed yet" banner (whose CLI alternative names a whole pipeline id),
 * the header actions ("Save as template" the longest), and runner labels,
 * organization names and commands with no break opportunity used to run past
 * the right edge; the Deployment card's labels must not break mid-word either. Checked on what the browser lays out, so it holds on any OS (the
 * screenshot set has the Linux render of the same page).
 */

import { test, expect, type Locator } from '@playwright/test';
import { signedInPage } from './support/backend';
import { PIPELINE, PIPELINE_ID, stubDeployablePipeline, TARGETS } from './support/fixtures/deploys';

/** The element's box is inside the viewport and its own content is not clipped. */
async function fitsWidth(el: Locator, width: number): Promise<void> {
  const box = await el.boundingBox();
  expect(box, 'element is laid out').not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  const clipped = await el.evaluate((node) => {
    const all = [node, ...node.querySelectorAll('*')] as HTMLElement[];
    return all.filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'auto' && getComputedStyle(n).overflowX !== 'scroll')
      .map((n) => `${n.tagName.toLowerCase()}: ${n.textContent?.trim().slice(0, 40)}`);
  });
  expect(clipped).toEqual([]);
}

// Real names have no break opportunity: a runner label, the organization that
// shares it, a pipeline name and an allowlist of comma-joined prefixes.
const LONG_RUNNER_LABEL = 'acmeplatformproduction_useast1_accountconnector_123456789012';
const PREFIX_MISMATCH = {
  ...TARGETS,
  runners: TARGETS.runners.map((r, i): Record<string, unknown> => ({
    ...r, deployable: false, reason: i === 2 ? 'deploy_not_enabled' : 'prefix_mismatch',
    ...(i === 0 ? { label: LONG_RUNNER_LABEL, isOwn: false, ownerOrgName: 'acmeholdingsplatformengineeringgroup' } : {}),
    // An own runner the caller can widen: the long, filled-in setup command.
    ...(i === 1 ? {
      isOwn: true,
      testable: true,
      prefixFix: {
        kind: 'widen',
        addPrefix: 'acmeholdingsplatformengineering-',
        prefixes: ['acmeplatformteam-', 'acmedataengineering-', 'acmeholdingsplatformengineering-'],
        awsAccountId: '123456789012',
        region: 'ap-southeast-2',
        command: 'pipeline-manager infra setup-account --deploy --region ap-southeast-2 --regions ap-southeast-2,us-east-1,eu-west-1 --account 3f9c2a7e-1b4d-4e8f-9a6c-0d2e5b7c8a91 --allowed-prefixes acmeplatformteam-,acmedataengineering-,acmeholdingsplatformengineering-',
      },
    } : {}),
  })).concat([{
    // An own runner of another organization identity: no widening offered.
    ...TARGETS.runners[1]!, id: 'runner-other-org', label: 'acmedataplatform_euwest1_connector', deployable: false, reason: 'prefix_mismatch', isOwn: true,
    prefixFix: { kind: 'other_organization', pipelineOrganization: 'acmeholdingsplatformengineering', runnerOrganization: 'acmeholdingsdataplatformengineering' },
  }]),
  preferred: null,
  setupCommand: 'pipeline-manager infra setup-account --deploy --allowed-prefixes acmeplatformteam-,acmedataengineering-,acmewebfrontend-',
};
const LONG_NAMES = { pipelineName: 'acmeholdingsplatformengineering_webfrontend_pipeline', organization: 'acmeholdingsplatformengineering' };

for (const width of [390, 320]) {
  test.describe(`at ${width} px`, () => {
    // isMobile honours the page's viewport meta like a phone does: content
    // wider than the screen widens the layout viewport (innerWidth grows with
    // it) and the page is drawn zoomed out or cut off. So every check is
    // against the device width, never innerWidth.
    test.use({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });

    for (const [name, targets, pipeline] of [
      ['no runner can deploy (the banner spells out the CLI alternative)', { ...TARGETS, runners: [], preferred: null }, {}],
      ['runners refuse with prefix_mismatch, long unbreakable names', PREFIX_MISMATCH, LONG_NAMES],
      ['a runner can deploy (the short banner)', TARGETS, {}],
    ] as const) {
      test(`pipeline page at ${width} px, ${name}: banner and header actions fit`, async ({ page }) => {
        const api = await signedInPage(page);
        stubDeployablePipeline(api);
        api.on(`GET /api/pipelines/${PIPELINE_ID}`, { json: { success: true, data: { pipeline: { ...PIPELINE, ...pipeline }, registration: { registered: false, hasEvents: false, lastDeployed: null, stackName: null, region: null } } } });
        api.on(`GET /api/pipelines/${PIPELINE_ID}/deploy-targets`, { json: { success: true, data: { ...targets, preferred: null } } });

        await page.goto(`/dashboard/pipelines/${PIPELINE_ID}`);
        const banner = page.getByRole('status').filter({ hasText: 'Not deployed yet' });
        await expect(banner).toBeVisible();
        await expect(page.getByTestId('deploy-pipeline-panel')).toBeVisible();
        if (targets === PREFIX_MISMATCH) {
          // The widen command and the other-organization reason are on the page, so the fit checks cover them.
          await expect(page.getByTestId('deploy-pipeline-panel').getByText('--allowed-prefixes acmeplatformteam-,acmedataengineering-,acmeholdingsplatformengineering-', { exact: false }).first()).toBeVisible();
          await expect(page.getByTestId('deploy-pipeline-panel').getByText('acmeholdingsdataplatformengineering', { exact: false }).first()).toBeVisible();
        }
        expect(await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]), 'the page is no wider than the phone').toEqual([width, width]);
        await fitsWidth(banner, width);
        await fitsWidth(page.getByTestId('deploy-pipeline-panel'), width);
        for (const action of ['Run pipeline', 'Edit', 'Save as template', 'Delete']) {
          await fitsWidth(page.getByRole('button', { name: action, exact: true }), width);
        }
        expect(api.pageErrors).toEqual([]);
      });
    }
  });
}

test.describe('a deployed pipeline at 320 px', () => {
  test.use({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });

  test('the Deployment card wraps its long values, never its labels mid-word', async ({ page }) => {
    const api = await signedInPage(page);
    stubDeployablePipeline(api);
    api.on(`GET /api/pipelines/${PIPELINE_ID}`, { json: { success: true, data: { pipeline: { ...PIPELINE, ...LONG_NAMES }, registration: { registered: true, hasEvents: true, lastDeployed: '2026-11-27T00:00:00Z', stackName: null, region: 'us-east-1' } } } });
    api.on('GET /api/pipelines/registry', { json: { success: true, data: {
      registry: [{ id: 'reg-1', pipelineId: PIPELINE_ID, pipelineName: LONG_NAMES.pipelineName, region: 'ap-southeast-2', stackName: `${LONG_NAMES.pipelineName}_stack`, lastDeployed: '2026-11-27T00:00:00Z' }],
      pagination: { total: 1, limit: 200, offset: 0, hasMore: false },
    } } });
    api.on(`GET /api/pipelines/${PIPELINE_ID}/runner-link`, { json: { success: true, data: {
      pipelineId: PIPELINE_ID, status: 'linked', checkedAt: '2026-11-27T00:00:00Z', detail: null, deliveriesPaused: false,
      runner: { id: 'runner-long', label: LONG_RUNNER_LABEL, health: 'healthy', lastDeliveryAt: null, ownerOrgName: null, isOwn: true, capabilities: [] },
    } } });

    await page.goto(`/dashboard/pipelines/${PIPELINE_ID}`);
    const card = page.locator('dl').filter({ has: page.getByText('Stack', { exact: true }) });
    await expect(card).toBeVisible();
    await expect(card.getByText(`${LONG_NAMES.pipelineName}_stack`)).toBeVisible();
    // Each label is one line: a long value beside it must not squeeze "Stack" into "Sta / ck".
    const brokenLabels = await card.locator('dt').evaluateAll((dts) => dts.filter((dt) => {
      const range = document.createRange();
      range.selectNodeContents(dt);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
    }).map((dt) => dt.textContent));
    expect(brokenLabels).toEqual([]);
    await fitsWidth(card, 320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
});
