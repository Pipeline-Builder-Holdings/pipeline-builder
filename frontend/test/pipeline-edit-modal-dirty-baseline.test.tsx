// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * EditPipelineModal's discard guard compares the access/status fields against
 * the RECORD it loaded, not against the list row it opened with. The list row
 * omits the owner columns, so seeding them from the full record is not an
 * edit: closing an untouched modal must not ask "Discard changes?".
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { apiFn, resetApiMock } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'u1', role: 'member', organizationId: 'org-1' } })));
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());

import EditPipelineModal from '@/components/pipeline/EditPipelineModal';

const PROPS = {
  project: 'web',
  organization: 'acme',
  pipelineName: 'acme-web-pipeline',
  synth: {
    source: { type: 'github', options: { repo: 'acme/web', branch: 'main' } },
    plugin: { name: 'cdk-synth' },
  },
};

// A list row: no `props`, no owner columns.
const SUMMARY = {
  id: 'pl-1', orgId: 'org-1', project: 'web', organization: 'acme', pipelineName: 'acme-web-pipeline',
  visibility: 'org', isActive: true, isDefault: false, createdAt: '2026-11-01T00:00:00Z', createdBy: 'u1',
} as never;

const FULL = {
  ...(SUMMARY as object), props: PROPS, description: '', keywords: [],
  updatedAt: '2026-11-02T00:00:00Z', updatedBy: 'u1', ownerId: 'u1', ownerType: 'user',
};

beforeEach(() => {
  resetApiMock();
  apiFn('getPipelineById').mockResolvedValue({ success: true, data: { pipeline: FULL } });
});

describe('EditPipelineModal — discard guard baseline', () => {
  it('closes an untouched modal straight away (seeding the owner from the record is not an edit)', async () => {
    const onClose = jest.fn<AnyFn>();
    render(<EditPipelineModal pipeline={SUMMARY} canPublish onClose={onClose} onSaved={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Project *');
    // Let the record's seed effect settle, as it has long before a person clicks.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('still asks once an access field is actually changed', async () => {
    const onClose = jest.fn<AnyFn>();
    render(<EditPipelineModal pipeline={SUMMARY} canPublish onClose={onClose} onSaved={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Project *');
    // Let the record's seed effect settle, as it has long before a person clicks.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    fireEvent.click(screen.getByLabelText('Default'));
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('EditPipelineModal — footer Cancel goes through the discard guard', () => {
  async function openSettled() {
    const onClose = jest.fn<AnyFn>();
    const onSaved = jest.fn<AnyFn>();
    render(<EditPipelineModal pipeline={SUMMARY} canPublish onClose={onClose} onSaved={onSaved} />);
    await screen.findByLabelText('Project *');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return { onClose, onSaved };
  }

  it('Cancel on an untouched modal closes straight away', async () => {
    const { onClose } = await openSettled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Cancel with unsaved edits asks before discarding', async () => {
    const { onClose } = await openSettled();
    fireEvent.change(screen.getByLabelText('Project *'), { target: { value: 'web-two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('after a save that stays open for plugin warnings, the saved edits are not "unsaved": Cancel closes and reports the save', async () => {
    apiFn('updatePipeline').mockResolvedValue({
      success: true,
      data: { pluginWarnings: [{ stage: 'Deploy', step: 'cdk-deploy', plugin: 'cdk-deploy', severity: 'high', message: 'CVE-1', code: 'PLUGIN_VULNERABLE' }] },
    });
    const { onClose, onSaved } = await openSettled();
    fireEvent.click(screen.getByLabelText('Default'));
    fireEvent.change(screen.getByLabelText('Project *'), { target: { value: 'web-two' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    await screen.findByLabelText('Repository *');
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    await screen.findByRole('button', { name: '+ Add Stage' });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByTestId('save-plugin-warnings');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
