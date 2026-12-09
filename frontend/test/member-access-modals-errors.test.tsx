// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Manage roles / Manage teams: a failed save is ANNOUNCED (an alert), not only
 * red text a screen reader passes over — and a partial failure keeps its
 * one-change-per-line layout.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { ManageRolesModal } from '@/components/members/ManageRolesModal';
import { ManageTeamsModal } from '@/components/members/ManageTeamsModal';
import type { OrganizationMember } from '@/types';

const BEE = { id: 'u2', username: 'bee' } as OrganizationMember;
const PARTIAL = '1 change applied, 1 failed:\nAuditor: refused\nRe-save to retry just the failed change.';

describe('member access modals report a failed save as an alert', () => {
  it('Manage roles', () => {
    render(
      <ManageRolesModal
        target={BEE} roles={[]} rolesListError={null} selectedRoleIds={new Set()} saving={false} error={PARTIAL}
        onToggleRole={jest.fn()} onRetry={jest.fn()} onSubmit={jest.fn()} onClose={jest.fn()}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Auditor: refused');
    expect(alert.className).toContain('whitespace-pre-line');
  });

  it('Manage teams', () => {
    render(
      <ManageTeamsModal
        target={BEE} roster={[]} loading={false} saving={false} error={PARTIAL} selectedTeamIds={new Set()}
        onToggleTeam={jest.fn()} onSubmit={jest.fn()} onClose={jest.fn()}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Auditor: refused');
    expect(alert.className).toContain('whitespace-pre-line');
  });
});
