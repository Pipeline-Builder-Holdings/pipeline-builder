// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The wizard's EDIT mode:
 *  - offers only versions this viewer may actually edit. The plugin list also
 *    returns the system catalog and (for a team) the parent org's plugins, which
 *    every write route answers not-found for, plus the managed toolchain, which
 *    the API refuses — picking one of those only ended in an error;
 *  - clearing the description SAVES the clear: it was sent as `undefined`
 *    ("leave it"), so the old text stayed while the success banner said
 *    "updated successfully".
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import WizardPluginTab from '../src/components/plugin/WizardPluginTab';

const listPlugins = jest.fn<AnyFn>();
const getPluginById = jest.fn<AnyFn>();
const updatePlugin = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listPlugins: (...a: unknown[]) => listPlugins(...a),
    getPluginById: (...a: unknown[]) => getPluginById(...a),
    updatePlugin: (...a: unknown[]) => updatePlugin(...a),
  },
}));
jest.mock('@/hooks/useBuildStatus', () => ({
  useBuildStatus: () => ({ status: 'idle', events: [], lastEvent: null }),
}));
let currentUser: Record<string, unknown> = { id: 'u1', organizationId: 'org-1', isSuperAdmin: false };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: currentUser })));

const base = {
  version: '1.0.0', pluginType: 'CodeBuildStep', computeType: 'MEDIUM', commands: ['run'], keywords: [],
  description: 'Lints', isActive: true, isDefault: false, createdBy: 'u1',
};
const own = { ...base, id: 'p-own', name: 'lint', orgId: 'org-1', visibility: 'org' };
const ownPrivateOther = { ...base, id: 'p-priv', name: 'secret-tool', orgId: 'org-1', visibility: 'private', createdBy: 'u2' };
const ownPublic = { ...base, id: 'p-pub', name: 'shared', orgId: 'org-1', visibility: 'public' };
const systemCatalog = { ...base, id: 'p-sys', name: 'snyk', orgId: '000000000000000000000001', visibility: 'public' };
const toolchain = { ...base, id: 'p-tc', name: 'cdk-synth', orgId: 'org-1', visibility: 'org' };

beforeEach(() => {
  jest.clearAllMocks();
  currentUser = { id: 'u1', organizationId: 'org-1', isSuperAdmin: false };
  listPlugins.mockResolvedValue({ success: true, data: { plugins: [own, ownPrivateOther, ownPublic, systemCatalog, toolchain] } });
  getPluginById.mockImplementation(async (id: unknown) => ({ success: true, data: { plugin: [own, ownPublic, systemCatalog].find((p) => p.id === id) } }));
  updatePlugin.mockResolvedValue({ success: true });
});

async function openEdit(canPublish: boolean) {
  render(<WizardPluginTab canPublish={canPublish} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
  fireEvent.click(screen.getByText('Edit existing'));
  await waitFor(() => expect(screen.getByRole('option', { name: /lint v1\.0\.0/ })).toBeInTheDocument());
}

describe('WizardPluginTab edit mode — what can be edited', () => {
  it('offers only the viewer\'s own org\'s writable, non-toolchain versions', async () => {
    await openEdit(false);
    expect(screen.queryByRole('option', { name: /snyk/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /cdk-synth/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /secret-tool/ })).not.toBeInTheDocument();
    // Public needs plugins:publish.
    expect(screen.queryByRole('option', { name: /shared/ })).not.toBeInTheDocument();
    expect(screen.getByText('1 available')).toBeInTheDocument();
  });

  it('offers a public version to a plugins:publish holder, and every org\'s to a super admin', async () => {
    currentUser = { id: 'u9', organizationId: 'org-9', isSuperAdmin: true };
    await openEdit(true);
    expect(screen.getByRole('option', { name: /shared/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /snyk/ })).toBeInTheDocument();
    // The managed toolchain is the Toolchain console's, for everyone.
    expect(screen.queryByRole('option', { name: /cdk-synth/ })).not.toBeInTheDocument();
  });
});

describe('WizardPluginTab edit mode — clearing the description', () => {
  it('sends the cleared description as null, not "leave it"', async () => {
    await openEdit(false);
    fireEvent.change(screen.getByDisplayValue('Select a plugin…'), { target: { value: 'p-own' } });
    await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('Lints'));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(updatePlugin).toHaveBeenCalled());
    const sent = at(updatePlugin.mock.calls, 0)[1] as Record<string, unknown>;
    expect(sent).toHaveProperty('description', null);
  }, 20_000);
});
