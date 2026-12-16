// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Recent actions panel's "audit" deep link goes to Audit activity, an
 * org-admin page (`adminOnly` in the nav). A viewer who cannot open that page
 * must not be offered a link that lands on a refusal.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react';

let user: unknown = null;
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user })));

import { RecentActionsPanel, type RecentAction } from '../src/components/registry/RecentActionsPanel';

const ACTIONS: RecentAction[] = [{ kind: 'delete', at: '2026-12-14T10:00:00.000Z', repo: 'app', ref: 'v1', digest: 'sha256:abc' }];

const base = { id: 'u1', email: 'u@acme.test', organizationId: 'org-1', permissions: ['observability:read', 'registry:read'] };

function open() {
  render(<RecentActionsPanel actions={ACTIONS} />);
  fireEvent.click(screen.getByText(/Recent actions/));
}

beforeEach(() => { user = null; });

describe('RecentActionsPanel — the audit deep link', () => {
  it('offers the link to an org admin who can open Audit activity', () => {
    user = { ...base, role: 'admin' };
    open();
    expect(screen.getByRole('link', { name: 'View in audit log' })).toBeInTheDocument();
  });

  it('withholds it from a member, for whom Audit activity is admin-only', () => {
    user = { ...base, role: 'member' };
    open();
    expect(screen.getByText('Deleted')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'View in audit log' })).toBeNull();
  });
});

describe('RecentActionsPanel — row keys', () => {
  it('keeps tags a bulk delete removed together (same time, same digest) as distinct rows', () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const at = '2026-12-14T10:00:00.000Z';
    render(<RecentActionsPanel actions={[
      { kind: 'delete', at, repo: 'app', ref: 'v1', digest: 'sha256:abc' },
      { kind: 'delete', at, repo: 'app', ref: 'latest', digest: 'sha256:abc' },
    ]} />);
    fireEvent.click(screen.getByText(/Recent actions/));
    expect(screen.getByText('app:v1')).toBeInTheDocument();
    expect(screen.getByText('app:latest')).toBeInTheDocument();
    expect(errors.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
    errors.mockRestore();
  });
});
