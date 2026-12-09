// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The parent picker names every plan that may parent a team. It searches every
 * tier in `TEAM_CAPABLE_TIERS` (Team, Business, Enterprise), so copy that says
 * "Team or Enterprise" told a Business admin their org could not have teams
 * while the picker was offering it.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { EligibleParentPicker } from '../src/components/teams/EligibleParentPicker';

const listOrganizations = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { organizations: [] } });
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listOrganizations: (...a: unknown[]) => listOrganizations(...a) },
}));

describe('EligibleParentPicker copy', () => {
  it('names the Business plan alongside Team and Enterprise', async () => {
    render(<EligibleParentPicker value={null} onChange={() => undefined} />);
    const field = screen.getByLabelText('Parent organization');
    expect(field).toHaveAttribute('placeholder', expect.stringMatching(/Team, Business or Enterprise/));
    expect(screen.getByText(/Only top-level organizations on the Team, Business or Enterprise plan can have teams/)).toBeInTheDocument();

    fireEvent.focus(field);
    expect(await screen.findByText(/No matching top-level organizations on the Team, Business or Enterprise plan/)).toBeInTheDocument();
  });
});
