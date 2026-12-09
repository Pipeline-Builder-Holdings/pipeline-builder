// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Create team dialog must not contradict itself: a team's quotas are
 * pooled under its root, so the intro may not also promise it "its own quotas".
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { CreateOrgModal } from '@/components/members/CreateOrgModal';
import type { UserOrgMembership } from '@/types';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/lib/api', () => ({ __esModule: true, default: { createOrganization: jest.fn() } }));

describe('CreateOrgModal copy', () => {
  it('says the team\'s quotas are pooled, and never that it gets its own', () => {
    const parent = { id: 'root', name: 'Acme', tier: 'team' } as unknown as UserOrgMembership;
    render(<CreateOrgModal parentOrg={parent} parentOrgId="root" onClose={jest.fn()} onCreated={jest.fn()} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/quotas are pooled under the parent organization/i);
    expect(dialog).not.toHaveTextContent(/its own [^.]*quotas/i);
  });
});
