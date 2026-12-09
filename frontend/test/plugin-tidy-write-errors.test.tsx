// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A refused tidying write is SAID, not swallowed: Keep (per version and the
 * digest banner's) and the never-tidy switch ran through `useMutation` with no
 * error surface — the failure was formatted into `error` and rendered nowhere,
 * so a click that changed nothing looked like it had simply been ignored.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));

const api = {
  keepPluginVersion: jest.fn<AnyFn>(),
  setPluginNeverTidy: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, k: string) => (api as Record<string, unknown>)[k] }) }));

import { PluginTidyControls, TidyKeepBanner } from '../src/components/plugin/PluginTidyControls';

const view = {
  settings: { autoTidy: 'on', staleAfterDays: 90, neverTidy: [], lastDigestAt: null },
  report: {
    mode: 'on',
    versions: [
      { pluginId: 'p-1', name: 'lint', version: '1.0.0', state: 'warned', deactivateAt: '2026-11-28T12:00:00.000Z', retireAt: null, bytes: 2048 },
    ],
  },
  canEdit: true,
  canKeep: true,
};

beforeEach(() => { jest.clearAllMocks(); });

describe('tidying writes that fail', () => {
  it('says when Keep was refused, and does not report a change', async () => {
    api.keepPluginVersion.mockRejectedValue(new Error('The version was deleted'));
    const onChanged = jest.fn<AnyFn>();
    render(<PluginTidyControls name="lint" view={view as never} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep 1.0.0' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The version was deleted'));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('says when the never-tidy switch was refused', async () => {
    api.setPluginNeverTidy.mockRejectedValue(new Error('Not allowed'));
    render(<PluginTidyControls name="lint" view={view as never} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not allowed'));
  });

  it('says when the digest banner\'s Keep was refused, and keeps the banner up', async () => {
    api.keepPluginVersion.mockRejectedValue(new Error('Gone'));
    const onDone = jest.fn<AnyFn>();
    render(<TidyKeepBanner pluginId="p-1" canWrite onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep this version' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Gone'));
    expect(onDone).not.toHaveBeenCalled();
  });
});
