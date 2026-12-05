// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A spinner next to visible "Loading…" text is announced twice when the spinner
 * carries its own `role="status"` label. InlineLoading makes the TEXT the status
 * and hides the spinner from assistive tech.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { InlineLoading } from '../src/components/ui/Loading';
import { ToolchainAdoptionPanel } from '../src/components/toolchain/ToolchainAdoptionPanel';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getToolchainAdoption: () => new Promise(() => {}) },
}));

describe('InlineLoading', () => {
  it('is one status whose name is the visible text; the spinner is hidden', () => {
    const { container } = render(<InlineLoading>Loading reviews…</InlineLoading>);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Loading reviews…');
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('defaults its text to "Loading…"', () => {
    render(<InlineLoading />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  });
});

describe('an inline loading site', () => {
  it('announces its loading text once', () => {
    render(<ToolchainAdoptionPanel releaseVersion="1.0.0" />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  });
});
