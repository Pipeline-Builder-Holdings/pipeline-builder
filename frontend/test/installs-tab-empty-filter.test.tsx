// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Installs tab's empty state follows the STATUS filter too. Filtering an
 * org that has installs down to a status with none (say "Denied") showed
 * "No installs — Install listings from the Catalog tab", telling the viewer
 * the org had nothing installed.
 */
import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const listPluginInstalls = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { listPluginInstalls: (...a: unknown[]) => listPluginInstalls(...a) } }));

import { InstallsTab } from '../src/components/plugin-installs/InstallsTab';

describe('InstallsTab empty state', () => {
  it('says nothing matches when a status filter leaves no rows, not that nothing is installed', async () => {
    listPluginInstalls.mockResolvedValue({ success: true, data: { installs: [] } });
    render(<InstallsTab canInstall usage={{}} />);
    expect(await screen.findByText(/Install listings from the Catalog tab/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Install status'), { target: { value: 'denied' } });
    await waitFor(() => expect(listPluginInstalls).toHaveBeenLastCalledWith({ status: 'denied', implicit: false }, expect.anything()));
    expect(await screen.findByText('No installs match')).toBeInTheDocument();
    expect(screen.getByText('Nothing matches this filter.')).toBeInTheDocument();
    expect(screen.queryByText(/Install listings from the Catalog tab/)).not.toBeInTheDocument();
  });
});
