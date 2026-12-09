// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connectors across an organization switch. The page stays mounted when
 * the org switcher swaps the active org, and the list was read once on mount —
 * so it went on listing the PREVIOUS org's connectors (with Upgrade buttons
 * aimed at runners the new org does not have) until a reload.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, waitFor } from '@testing-library/react';

let user = { organizationId: 'org-a' };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user })));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

const getPipelineRunners = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getPipelineRunners: (...a: unknown[]) => getPipelineRunners(...a),
    upgradePipelineRunner: jest.fn<AnyFn>(),
    getPipelineRunnerUpgrade: jest.fn<AnyFn>(),
  },
}));

import { RunnersDashboard } from '../src/components/runners/RunnersDashboard';

const runner = (id: string, label: string) => ({
  id, orgId: 'x', label, functionUrl: null, shareWithTeams: false, version: '6.5.25', latestVersion: '6.5.25', updateAvailable: false,
  regions: ['us-east-1'], health: 'healthy', status: 'active', lastDeliveryAt: null, createdAt: '2026-11-01T00:00:00Z',
  jwksUrl: null, pipelineCount: 0, capabilities: [], shareDeploysWithTeams: false, pipelinePrefixes: [], enableDeploy: null,
  isDefault: false, upgrade: null, upgradeInstructions: null,
});

beforeEach(() => {
  jest.clearAllMocks();
  user = { organizationId: 'org-a' };
  getPipelineRunners.mockImplementation(async () => ({
    data: {
      available: true, defaultExplicit: false, inherited: [],
      own: [user.organizationId === 'org-a' ? runner('ra', 'alpha-connector') : runner('rb', 'beta-connector')],
    },
  }));
});

describe('RunnersDashboard — switching organization', () => {
  it('lists the new org\'s connectors, not the previous org\'s', async () => {
    const { rerender } = render(<RunnersDashboard readOnly={false} />);
    expect(await screen.findByText('alpha-connector')).toBeInTheDocument();

    user = { organizationId: 'org-b' };
    rerender(<RunnersDashboard readOnly={false} />);

    expect(await screen.findByText('beta-connector')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('alpha-connector')).not.toBeInTheDocument());
  });
});
