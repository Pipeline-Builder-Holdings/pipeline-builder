// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * TeamsCard on its own:
 *   - a team row's "More actions" menu keeps the menu keyboard contract every
 *     other menu keeps (focus on the first item when it opens, the arrow keys
 *     move, Escape closes and returns focus to the trigger);
 *   - the settings drawer follows the team LIST, so after a rename re-reads the
 *     list the drawer's title names the team as it is now, not as it was.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react';
import { TeamsCard } from '../src/components/teams/TeamsCard';
import type { OrgTeamRef } from '../src/lib/api/domains/organizations-hierarchy';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));
jest.mock('@/components/teams/TeamSettingsDrawer', () => ({
  __esModule: true,
  TeamSettingsDrawer: ({ team }: { team: { orgName: string } }) => <div data-testid="team-drawer">{team.orgName}</div>,
}));
jest.mock('@/lib/api', () => ({ __esModule: true, default: {} }));

const team = (orgName: string): OrgTeamRef => ({ orgId: 'team-1', orgName } as OrgTeamRef);

function renderCard(teams: OrgTeamRef[]) {
  const props = {
    parentOrgId: 'org-1',
    parentOrgName: 'Acme',
    deletedTeams: [],
    canManageMembers: true,
    canOrgSettings: true,
    canManageSettings: true,
    onOpen: jest.fn(),
    onAddMember: jest.fn(),
    onChanged: jest.fn(async () => undefined),
  };
  const view = render(<TeamsCard {...props} teams={teams} />);
  return { ...view, rerenderWith: (next: OrgTeamRef[]) => view.rerender(<TeamsCard {...props} teams={next} />) };
}

describe('TeamsCard row menu', () => {
  it('moves focus into the menu on open and back to the trigger on Escape', () => {
    renderCard([team('Platform')]);
    const trigger = screen.getByRole('button', { name: 'More actions for Platform' });
    fireEvent.click(trigger);

    const first = screen.getAllByRole('menuitem')[0];
    expect(first).toHaveTextContent(/export data/i);
    expect(first).toHaveFocus();

    fireEvent.keyDown(screen.getByRole('menuitem', { name: /export data/i }), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: /delete team/i })).toHaveFocus();

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe('TeamsCard settings drawer', () => {
  it('names the team as the list now has it after a rename', () => {
    const { rerenderWith } = renderCard([team('Platform')]);
    fireEvent.click(screen.getByRole('button', { name: 'Manage Platform' }));
    expect(screen.getByTestId('team-drawer')).toHaveTextContent('Platform');

    // The rename's onChanged re-read the list.
    rerenderWith([team('Platform Core')]);
    expect(screen.getByTestId('team-drawer')).toHaveTextContent('Platform Core');
  });
});
