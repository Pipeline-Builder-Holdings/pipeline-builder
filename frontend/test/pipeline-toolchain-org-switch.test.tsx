// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pipeline toolchain across an organization switch. The settings page stays
 * mounted when the org switcher swaps the active org, and the card read the
 * toolchain once, on mount — so after a switch it showed the PREVIOUS org's
 * default (and seeded the picker from it), while a save would land on the new
 * org (the token's).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, waitFor } from '@testing-library/react';

let user = { organizationId: 'org-a' };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user })));
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

const getToolchainOrgDefault = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getToolchainOrgDefault: (...a: unknown[]) => getToolchainOrgDefault(...a),
    getToolchainEligible: async () => ({ success: true, data: { platformDefault: null, releases: [], retiredInUse: [] } }),
    getToolchainOrgDefaultHistory: async () => ({ success: true, data: { history: [] } }),
  },
}));

import { PipelineToolchainSettings } from '../src/components/settings/PipelineToolchainSettings';

const view = (releaseVersion: string) => ({
  effective: { releaseVersion, resolvedVia: 'default' },
  orgDefault: null,
  inheritedFrom: null,
  canary: { member: false, releaseVersion: null, effective: false },
  platformDefault: releaseVersion,
  counts: { pipelines: 1, pinned: 0, behind: 0 },
  pinnedReleases: [],
});

beforeEach(() => {
  jest.clearAllMocks();
  user = { organizationId: 'org-a' };
  getToolchainOrgDefault.mockImplementation(async () => ({
    success: true, data: view(user.organizationId === 'org-a' ? '1.4.2' : '7.7.7'),
  }));
});

describe('PipelineToolchainSettings — switching organization', () => {
  it('re-reads the toolchain for the new org', async () => {
    const { rerender } = render(<PipelineToolchainSettings canEdit readOnly={false} />);
    expect((await screen.findAllByText(/1\.4\.2/)).length).toBeGreaterThan(0);

    user = { organizationId: 'org-b' };
    rerender(<PipelineToolchainSettings canEdit readOnly={false} />);

    expect((await screen.findAllByText(/7\.7\.7/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryAllByText(/1\.4\.2/)).toHaveLength(0));
  });
});
