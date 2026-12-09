// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The platform-admin grant history in the edit-user modal:
 *   - its toggle is a disclosure (`aria-expanded`), and a plain button rather
 *     than a submit;
 *   - a failed read says it failed, and does NOT also claim "No grant events on
 *     file" — an empty answer and no answer are different things.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { SysadminGrantHistory } from '../src/components/users/SysadminGrantHistory';

const listAuditEvents = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listAuditEvents: (...a: unknown[]) => listAuditEvents(...a) },
}));

beforeEach(() => { jest.clearAllMocks(); });

describe('SysadminGrantHistory', () => {
  it('is a disclosure button that reports its state', () => {
    listAuditEvents.mockResolvedValue({ success: true, data: { events: [] } });
    render(<SysadminGrantHistory userId="u1" isSuperAdmin={false} />);
    const toggle = screen.getByRole('button', { name: /platform-admin grant history/i });
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the failure without an "empty" claim beside it', async () => {
    listAuditEvents.mockRejectedValue(new Error('audit service down'));
    render(<SysadminGrantHistory userId="u1" isSuperAdmin={false} />);
    fireEvent.click(screen.getByRole('button', { name: /platform-admin grant history/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('audit service down');
    expect(screen.queryByText(/no grant events on file/i)).not.toBeInTheDocument();
  });

  it('says there are none when the read succeeds empty', async () => {
    listAuditEvents.mockResolvedValue({ success: true, data: { events: [] } });
    render(<SysadminGrantHistory userId="u1" isSuperAdmin={false} />);
    fireEvent.click(screen.getByRole('button', { name: /platform-admin grant history/i }));
    expect(await screen.findByText(/no grant events on file/i)).toBeInTheDocument();
  });
});
