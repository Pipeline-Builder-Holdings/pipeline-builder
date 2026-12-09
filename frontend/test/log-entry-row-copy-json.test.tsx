// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A log row's "Copy as JSON" must say when the clipboard refused the write,
 * instead of quietly reading "Copy as JSON" again as if nothing happened.
 */
import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LogEntryRow } from '../src/components/observability/LogEntryRow';

const entry = { time: Date.parse('2026-12-02T23:12:49.486Z'), line: 'boom', labels: { level: 'error' } };

function mockClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, writable: true, value: { writeText } });
}

describe('LogEntryRow Copy as JSON', () => {
  it('reports a refused clipboard write', async () => {
    mockClipboard(jest.fn<AnyFn>().mockRejectedValue(new Error('denied')));
    render(<LogEntryRow entry={entry} wrap={false} showOrg={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show log entry details' }));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy as JSON' })); });

    expect(screen.getByRole('button', { name: /clipboard unavailable/i })).toBeInTheDocument();
  });

  it('confirms a successful copy', async () => {
    mockClipboard(jest.fn<AnyFn>().mockResolvedValue(undefined));
    render(<LogEntryRow entry={entry} wrap={false} showOrg={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show log entry details' }));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy as JSON' })); });

    expect(screen.getByRole('button', { name: 'Copied JSON' })).toBeInTheDocument();
  });
});
