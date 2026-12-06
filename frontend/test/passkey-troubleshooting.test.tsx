// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The passkey troubleshooting disclosure loads its help section on first open.
 * A load that fails (a chunk that never arrives after a deploy) must not leave
 * the panel saying "Loading…" forever.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('@/lib/help/generated/authentication', () => { throw new Error('ChunkLoadError'); });

import { PasskeyTroubleshooting } from '../src/components/auth/SignInCard/PasskeyTroubleshooting';

describe('PasskeyTroubleshooting', () => {
  it('says the help could not be loaded instead of loading forever', async () => {
    render(<PasskeyTroubleshooting />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Passkey troubleshooting' })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(screen.getByText(/couldn.t load/i)).toBeInTheDocument();
  });
});
