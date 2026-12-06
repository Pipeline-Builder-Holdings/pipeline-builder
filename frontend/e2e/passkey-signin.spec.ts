// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Passkey sign-in from the landing page, in a real browser with a virtual
 * authenticator (support/fixtures/session.ts `addSignInPasskey`):
 *
 *  - the page arms the autofill (conditional UI) request on load, and fetches
 *    the button's challenge (`mode: 'button'`) once a tap looks likely — here,
 *    the pointer over the button; the tap replaces the waiting autofill
 *    request and goes straight to the browser with that challenge — no request
 *    between the tap and the authenticator — and the session opens;
 *  - when the options answers are slow enough that the tap lands before any
 *    arrived, the button still completes (it waits for its challenge, and the
 *    late autofill request stands down instead of aborting it);
 *  - an authenticator that never answers leaves a visible wait with a Cancel
 *    that ends it — with no error, focus back on the passkey button.
 */

import { test, expect } from '@playwright/test';
import { OWNER, stubBackend } from './support/backend';
import { addSignInPasskey, passkeyOutcomes } from './support/fixtures/session';

const passkeyButton = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Sign in with a passkey' });

/** The options requests so far. `next dev` runs React StrictMode, which mounts the card twice. */
const optionsCalls = (api: import('./support/backend').Backend) => api.calls('POST /api/auth/webauthn/login/options').length;
/** The options requests that asked for the BUTTON's (longer-lived) challenge. */
const buttonOptionsCalls = (api: import('./support/backend').Backend) =>
  api.calls('POST /api/auth/webauthn/login/options').filter((c) => (c.json as { mode?: string } | null)?.mode === 'button').length;

/** Point at the passkey button and wait until its challenge has been asked for. */
async function warmButton(page: import('@playwright/test').Page, api: import('./support/backend').Backend) {
  await passkeyButton(page).hover();
  await expect.poll(() => buttonOptionsCalls(api)).toBeGreaterThanOrEqual(1);
}

test('the button signs in with the challenge fetched before the tap, replacing the armed autofill request', async ({ page }) => {
  const api = await stubBackend(page);
  const { setPresence } = await addSignInPasskey(page, api);

  await page.goto('/');
  // On load: the autofill request armed (it reports `started` once the browser holds it);
  // then the pointer reaches the button, which fetches its challenge ahead of the tap.
  await expect.poll(() => passkeyOutcomes(api)).toContain('autofill:started');
  expect(api.calls('POST /api/auth/webauthn/login/options').every((c) => ['autofill', 'button'].includes((c.json as { mode?: string }).mode ?? ''))).toBe(true);
  await warmButton(page, api);
  const beforeTap = optionsCalls(api);
  await setPresence('automatic');
  await passkeyButton(page).click();

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByText(`Welcome back, ${OWNER.username}`)).toBeVisible();
  // The tap cost no request of its own: it signed in with a challenge fetched before it.
  expect(optionsCalls(api)).toBe(beforeTap);
  const verify = api.call('POST /api/auth/webauthn/login/verify');
  const loadTime = Array.from({ length: beforeTap }, (_, i) => `cer-login-${i + 1}`);
  expect(loadTime).toContain((verify.json as { ceremonyId: string }).ceremonyId);
  expect(verify.json).toMatchObject({ response: { type: 'public-key' } });
  expect(api.calls('POST /api/auth/webauthn/login/verify')).toHaveLength(1);
  // What the browser saw was reported: the autofill request armed then replaced, the button's request started and succeeded.
  await expect.poll(() => passkeyOutcomes(api)).toEqual(expect.arrayContaining([
    'autofill:started', 'autofill:aborted_superseded', 'button:started', 'button:succeeded',
  ]));
  expect(api.pageErrors).toEqual([]);
});

test('a tap before any options arrived still signs in through the button', async ({ page }) => {
  const api = await stubBackend(page);
  const { setPresence } = await addSignInPasskey(page, api, { optionsDelayMs: 2_500 });

  await page.goto('/');
  await expect(passkeyButton(page)).toBeEnabled();
  // The load-time option requests are still in flight.
  await expect.poll(() => optionsCalls(api)).toBeGreaterThanOrEqual(1);
  await setPresence('automatic');
  await passkeyButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Waiting for your passkey…' })).toBeVisible();

  await expect(page).toHaveURL(/\/dashboard/);
  expect(api.calls('POST /api/auth/webauthn/login/verify')).toHaveLength(1);
  // The late autofill challenge never reached the browser: only the button started a request.
  await expect.poll(() => passkeyOutcomes(api)).toContain('button:succeeded');
  expect(passkeyOutcomes(api)).not.toContain('autofill:started');
  expect(api.pageErrors).toEqual([]);
});

test('Cancel ends a wait the authenticator never answers, with no error', async ({ page }) => {
  const api = await stubBackend(page);
  // Presence stays manual: the button's request waits for a touch that never comes.
  await addSignInPasskey(page, api);

  await page.goto('/');
  await expect.poll(() => passkeyOutcomes(api)).toContain('autofill:started');
  await warmButton(page, api);
  const beforeTap = optionsCalls(api);
  await passkeyButton(page).click();

  const waiting = page.getByRole('status').filter({ hasText: 'Waiting for your passkey…' });
  await expect(waiting).toBeVisible();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeFocused();
  await cancel.click();

  await expect(waiting).toBeHidden();
  await expect(passkeyButton(page)).toBeFocused();
  // No error banner (Next's own route announcer is an empty `alert`, hence the text filter).
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/dashboard/);
  expect(api.calls('POST /api/auth/webauthn/login/verify')).toHaveLength(0);
  await expect.poll(() => passkeyOutcomes(api)).toEqual(expect.arrayContaining(['button:started', 'button:cancelled_by_user']));
  // The attempt ended without a session: autofill is armed again, and focus back on the button fetches its next challenge.
  await expect.poll(() => optionsCalls(api)).toBe(beforeTap + 2);
  expect(api.pageErrors).toEqual([]);
});
