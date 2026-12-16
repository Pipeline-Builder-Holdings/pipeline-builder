// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * axe-core scans against the stubbed backend: the public pages, EVERY
 * dashboard page the stub's system admin can reach from the nav (rail,
 * Platform sub-groups, avatar and help menus, ⌘K-only tab entries — see
 * support/pages.ts), and the main modals opened the way a person opens them.
 * A scan FAILS on any `serious` or `critical` violation (WCAG 2.x A/AA rules)
 * that is not on the known-findings list below.
 *
 * KNOWN_FINDINGS is a ratchet, not an exemption list: each entry is a product
 * finding that exists today, recorded so this suite gates NEW regressions while
 * the fix lands separately. Fixing one makes its entry stale, and a stale entry
 * fails the scan ("no longer present — remove it") so the list only shrinks.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { SYSADMIN, ok, signedInPage, stubBackend } from './support/backend';
import { TOOLCHAIN_SETTINGS_HREF, stubPipelineToolchain } from './support/fixtures/toolchain';
import { SYSADMIN_NAV_PAGES, openDeletePipeline, openDeletePlugin, openSupportFloor, settle, type OpenedModal } from './support/pages';
import { openIdleWarning, openStepUp } from './support/fixtures/session';
import { openKmsConfig } from './support/fixtures/admin';
import { stubInbox } from './support/fixtures/inbox';
import { stubStorageCleanup } from './support/fixtures/storage';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// The app honours prefers-reduced-motion (globals.css + MotionConfig), so a
// scan never catches an element half-way through its entrance fade — a
// mid-fade heading reads as a contrast failure that no user sees at rest.
test.use({ reducedMotion: 'reduce' });

/**
 * Rule ids with serious/critical findings in the product today, per scan name
 * (the test title after "axe: ", without the href); SHELL applies to every
 * signed-in page. Each entry is a product fix reported with its selector;
 * remove the entry with the fix. Both are empty: every finding recorded here
 * has been fixed, and a new one fails its scan.
 */
const SHELL: string[] = [];
const KNOWN_FINDINGS: Record<string, string[]> = {};

function known(name: string, signedIn: boolean): Set<string> {
  return new Set([...(signedIn ? SHELL : []), ...(KNOWN_FINDINGS[name] ?? [])]);
}

async function scan(page: Page, name: string, signedIn: boolean, include?: Locator) {
  let builder = new AxeBuilder({ page }).withTags(WCAG)
    // Next's dev-mode overlay is not the app.
    .exclude('nextjs-portal');
  if (include) {
    // A modal is scanned on its own: the page under it is scanned elsewhere.
    const id = await include.evaluate((el) => {
      el.setAttribute('data-axe-scope', '1');
      return '[data-axe-scope="1"]';
    });
    builder = builder.include(id);
  }
  const results = await builder.analyze();
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const summary = blocking.map((v) => `${v.id} [${v.impact}] ×${v.nodes.length}: ${v.help} — ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(' | ')}`);
  if (summary.length) console.log(`axe ${name}:\n  ${summary.join('\n  ')}`);

  // A modal scan excludes the shell, so only the page's own findings apply.
  const expected = known(name, signedIn && !include);
  const found = new Set(blocking.map((v) => v.id));
  expect([...found].filter((id) => !expected.has(id)), `new serious/critical axe violations on ${name}:\n${summary.join('\n')}`).toEqual([]);
  expect([...expected].filter((id) => !found.has(id)), `known findings no longer present on ${name} — remove them from KNOWN_FINDINGS`).toEqual([]);
}

// ---------------------------------------------------------------------------
// Public pages
// ---------------------------------------------------------------------------

const PUBLIC: { name: string; path: string; ready: (p: Page) => Locator }[] = [
  { name: 'landing / sign-in', path: '/', ready: (p) => p.getByRole('heading', { name: 'Sign in' }) },
  { name: 'register', path: '/auth/register', ready: (p) => p.getByRole('button', { name: /create account/i }).first() },
  { name: 'forgot password', path: '/auth/forgot-password', ready: (p) => p.getByRole('heading').first() },
  { name: 'verify email', path: '/auth/verify-email', ready: (p) => p.getByText('Verification failed') },
  { name: 'marketplace register', path: '/marketplace/register', ready: (p) => p.getByText(/No AWS Marketplace registration token/) },
];

for (const pc of PUBLIC) {
  test(`axe: ${pc.name}`, async ({ page }) => {
    await stubBackend(page);
    await page.goto(pc.path);
    await expect(pc.ready(page)).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(400);
    await scan(page, pc.name, false);
  });
}

// ---------------------------------------------------------------------------
// Every dashboard page in the nav
// ---------------------------------------------------------------------------

test('the walk covers every nav entry the sysadmin sees rendered', async ({ page }) => {
  await signedInPage(page, SYSADMIN);
  await page.goto('/dashboard');
  await expect(page.getByRole('link', { name: 'Pipelines', exact: true })).toBeVisible();
  const walked = new Set(SYSADMIN_NAV_PAGES.map((p) => p.href));
  const rail = await page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'Pipelines', exact: true }) })
    .locator('a[href^="/dashboard"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!));
  const menus: string[] = [];
  for (const name of ['Account menu', 'Help and resources']) {
    const trigger = page.getByRole('banner').getByRole('button', { name }).first();
    await trigger.click();
    const menu = page.getByRole('menu').first();
    await expect(menu).toBeVisible();
    menus.push(...await menu.locator('a[href^="/dashboard"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!)));
    await page.keyboard.press('Escape');
  }
  // Quick actions (`?create=1`) open a modal on a page already walked.
  const pages = [...rail, ...menus].filter((h) => !h.includes('create=1'));
  expect(pages.length).toBeGreaterThan(30);
  expect(pages.filter((h) => !walked.has(h)), 'rendered nav entries missing from SYSADMIN_NAV_PAGES').toEqual([]);
});

for (const np of SYSADMIN_NAV_PAGES) {
  const name = `${np.where} › ${np.title}`;
  test(`axe: ${name} (${np.href})`, async ({ page }) => {
    const api = await signedInPage(page, SYSADMIN);
    if (np.href.startsWith('/dashboard/inbox')) stubInbox(api, SYSADMIN);
    if (np.href.includes('tab=storage')) stubStorageCleanup(api);
    await page.goto(np.href);
    await settle(page);
    await scan(page, name, true);
    expect(api.pageErrors).toEqual([]);
  });
}

// The Pipeline toolchain card (Settings → Organization → Pipelines) with its
// older releases expanded, the worse-scan badge and the "Manage releases"
// links: the nav walk never opens that section, nor expands the list.
test('axe: settings pipeline toolchain, older releases expanded', async ({ page }) => {
  const api = await signedInPage(page, SYSADMIN);
  stubPipelineToolchain(api);
  await page.goto(TOOLCHAIN_SETTINGS_HREF);
  // The section's other cards read routes this scan does not stub; the card is scanned on its own.
  const card = page.getByTestId('pipeline-toolchain');
  await expect(card.getByRole('radio', { name: 'Release 1.4.2' })).toBeVisible();
  await card.getByRole('button', { name: 'Show 2 older releases' }).click();
  await expect(card.getByRole('radio', { name: 'Release 1.4.0' })).toBeVisible();
  await expect(card.getByText('More vulnerabilities than the default')).toBeVisible();
  await expect(page.getByRole('link', { name: /manage releases/i })).toBeVisible();
  await scan(page, 'settings pipeline toolchain', true, card);
  expect(api.pageErrors).toEqual([]);
});

// The Ask drawer, open with a streamed answer, its sources and the rating row
// on screen: the nav walk never opens it.
test('axe: Ask drawer with an answer', async ({ page }) => {
  const api = await signedInPage(page, SYSADMIN);
  api.on('GET /api/ask-agent/availability', ok({ available: true }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: {} }));
  const events = [
    { type: 'sources', data: [{ id: 'authentication.md#setting-up-sso', doc: 'authentication.md', title: 'Setting up SSO', url: 'docs/authentication#setting-up-sso' }] },
    { type: 'token', data: 'Open Settings, then Authentication.' },
    { type: 'done', data: { servedBy: { provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5' }, slotsCharged: 1 } },
  ];
  await page.route('**/api/ask-agent/agent/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  await page.goto('/dashboard');
  await page.getByRole('banner').getByRole('button', { name: 'Ask', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });
  await drawer.getByLabel('Ask a question').fill('How do I set up SSO?');
  await drawer.getByLabel('Ask a question').press('Enter');
  await expect(drawer.getByRole('link', { name: 'Authentication & SSO' })).toBeVisible();
  await expect(drawer.getByLabel('This answer was helpful')).toBeVisible();
  await page.waitForTimeout(400);
  await scan(page, 'ask drawer', true, drawer);
  expect(api.pageErrors).toEqual([]);
});

// The Ask drawer when it offers help topics only: a deployment with no Platform
// model (treated like Ask turned off — no notice), and Ask outside its window
// (the notice is a status region the reader is told about).
for (const c of [
  { name: 'no Platform model', availability: { available: false, reason: 'platform-model-disabled', message: 'The assistant answers only with the platform model, which this deployment does not have.' }, notice: false },
  { name: 'outside Ask\'s window', availability: { available: false, reason: 'ask-scheduled-off', message: 'Ask runs 08:00-17:00 EST on weekdays and is off right now; back Monday at 08:00 EST', resumesAt: '2099-01-05T13:00:00.000Z' }, notice: true },
]) {
  test(`axe: Ask drawer, help topics only (${c.name})`, async ({ page }) => {
    const api = await signedInPage(page, SYSADMIN);
    api.on('GET /api/ask-agent/availability', ok(c.availability));
    await page.goto('/dashboard');
    await page.getByRole('banner').getByRole('button', { name: 'Ask', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Ask the platform assistant' });
    await expect(drawer.getByPlaceholder('Search help topics…')).toBeVisible();
    await expect(drawer.getByLabel('Ask a question')).toHaveCount(0);
    await expect(drawer.getByRole('status').filter({ hasText: c.availability.message })).toHaveCount(c.notice ? 1 : 0);
    await page.waitForTimeout(400);
    await scan(page, `ask drawer help-only ${c.name}`, true, drawer);
    expect(api.pageErrors).toEqual([]);
  });
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

const MODALS: { name: string; open: (page: Page) => Promise<OpenedModal> }[] = [
  { name: 'step-up', open: openStepUp },
  { name: 'idle warning', open: openIdleWarning },
  { name: 'delete pipeline', open: openDeletePipeline },
  { name: 'delete plugin', open: openDeletePlugin },
  { name: 'KMS config', open: (page) => openKmsConfig(page) },
  { name: 'support floor', open: openSupportFloor },
];

for (const m of MODALS) {
  test(`axe: modal ${m.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1100 });
    const { dialog } = await m.open(page);
    await page.waitForTimeout(400);
    await scan(page, `modal ${m.name}`, true, dialog);
  });
}
