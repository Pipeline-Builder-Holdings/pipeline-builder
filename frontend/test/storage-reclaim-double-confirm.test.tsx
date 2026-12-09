// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * StorageReclaimCard: a double click on "Retire version" must send ONE prune.
 * The dialog's busy state disables the button only a render later, so a
 * second click in the same tick used to fire a second delete for a version the
 * first had already removed — and its 404 then showed as a failure.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const getStorageReclaim = jest.fn<AnyFn>();
const pruneStorageVersion = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getStorageReclaim: (...a: unknown[]) => getStorageReclaim(...a),
    pruneStorageVersion: (...a: unknown[]) => pruneStorageVersion(...a),
  },
}));

import { StorageReclaimCard } from '@/components/quotas/StorageReclaimCard';

const plan = {
  orgId: 'org-1', bytes: 2 * 1024 ** 3, reclaimableBytes: 50 * 1024 * 1024,
  usedLabel: '2.0 GB', reclaimableLabel: '50 MB', incomplete: false, computedAt: 0,
  candidates: [{
    repo: 'org-org-1/one', tag: '1.0.0', pluginName: 'one', version: '1.0.0',
    totalBytes: 50 * 1024 * 1024, marginalBytes: 50 * 1024 * 1024, marginalLabel: '50 MB',
    eligible: true, reason: null, blockedBy: [],
  }],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ can: () => true });
  getStorageReclaim.mockResolvedValue({ success: true, data: plan });
  pruneStorageVersion.mockResolvedValue({ success: true });
});

describe('StorageReclaimCard double confirm', () => {
  it('sends one prune for a double click on Retire version', async () => {
    let finish: (v: unknown) => void = () => {};
    pruneStorageVersion.mockImplementation(() => new Promise((r) => { finish = r; }));
    render(<StorageReclaimCard />);
    fireEvent.click(await screen.findByRole('button', { name: /^Retire one 1\.0\.0$/ }));
    const confirm = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Retire version' });

    act(() => { confirm.click(); confirm.click(); });

    await act(async () => { finish({ success: true }); });
    await waitFor(() => expect(getStorageReclaim).toHaveBeenCalledTimes(2));
    expect(pruneStorageVersion).toHaveBeenCalledTimes(1);
  });
});
