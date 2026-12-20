// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Test connection" stays pending while the admin signs in at the IdP in a
 * popup. The page re-renders meanwhile (a switch flipped, another save), and
 * the report must reach the handler of the CURRENT render: the one captured at
 * the click closes over the old config and would write it back over the new.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act } from '@testing-library/react';

const REPORT = { ok: false, protocol: 'oidc', testedAt: '2026-11-01T00:00:00Z', reason: 'no_email', message: 'No email.', recorded: true };
let signedIn!: (r: unknown) => void;
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    startSsoTest: async () => ({ success: true, data: { url: '#idp', state: 'st' } }),
    completeSsoTest: async () => ({ success: true, data: { report: REPORT } }),
  },
}));
jest.mock('../src/components/sso/test-channel', () => ({
  __esModule: true,
  awaitSsoTestResult: () => new Promise((resolve) => { signedIn = resolve; }),
}));

import { SsoTestConnection } from '../src/components/sso/SsoTestConnection';

it('hands the report to the newest onReport, not the one from the click', async () => {
  const open = jest.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, close: jest.fn() } as never);
  const before = jest.fn<AnyFn>();
  const after = jest.fn<AnyFn>();
  const { rerender } = render(<SsoTestConnection orgId="org-1" onReport={before} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /test connection/i })); });
  rerender(<SsoTestConnection orgId="org-1" onReport={after} />);
  await act(async () => { signedIn({ code: 'c' }); });
  expect(after).toHaveBeenCalledWith(REPORT);
  expect(before).not.toHaveBeenCalled();
  open.mockRestore();
});
