// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What the template / import modals must not lose or mix up:
 *  - a template is never saved from the previously chosen pipeline while the
 *    newly chosen one is loading or failed to load;
 *  - a replaced value that needs JSON escaping is swapped, keys and
 *    already-inserted placeholders are left alone;
 *  - a typed-but-unsaved form asks before closing, and a request in flight
 *    can't be closed over;
 *  - an edit form never opens on an incomplete record, and says when a reload failed.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { ApiError } from '../src/lib/api/errors';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'u1', role: 'member', organizationId: 'org-1' } })));
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());

import { CreateTemplateModal } from '@/components/pipeline/CreateTemplateModal';
import EditTemplateModal from '@/components/pipeline/EditTemplateModal';
import EditPipelineModal from '@/components/pipeline/EditPipelineModal';
import { ImportTemplateModal } from '@/components/pipeline/ImportTemplateModal';
import BulkImportPipelinesModal from '@/components/pipeline/BulkImportPipelinesModal';
import { clearQueryCache } from '@/lib/query-cache';
import { at } from './helpers/at';

const propsFor = (repo: string) => ({
  project: 'web', organization: 'acme', pipelineName: 'acme-web-pipeline',
  synth: { source: { type: 'github', options: { repo, branch: 'main' } }, plugin: { name: 'cdk-synth' } },
});
const pipeline = (id: string, repo: string, over: object = {}) => ({
  id, orgId: 'org-1', project: id, organization: 'acme', pipelineName: id, visibility: 'org', isActive: true, isDefault: false,
  createdAt: '2026-11-01T00:00:00Z', createdBy: 'u1', updatedAt: '2026-11-02T00:00:00Z', props: propsFor(repo), ...over,
});
const A = pipeline('pl-a', 'acme/a');
const B = pipeline('pl-b', 'acme/b');

const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
const discardPrompt = () => screen.queryByText('Discard changes?');
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  resetApiMock();
  clearQueryCache();
});

describe('CreateTemplateModal', () => {
  const createBtn = () => screen.getByRole('button', { name: 'Create template' });
  const open = (props: Record<string, unknown> = {}) => {
    const onClose = jest.fn<AnyFn>();
    render(<CreateTemplateModal canPublish onClose={onClose} onCreated={jest.fn<AnyFn>()} {...props} />);
    return { onClose };
  };

  it('cannot save the previous pipeline while the newly chosen one failed to load', async () => {
    apiFn('listAllPipelines').mockResolvedValue([A, B]);
    apiFn('getPipelineById').mockResolvedValueOnce({ success: true, data: { pipeline: A } }).mockResolvedValueOnce({ success: false });
    open();
    await screen.findByRole('option', { name: 'pl-b' });
    fireEvent.change(screen.getByLabelText('Source pipeline'), { target: { value: 'pl-a' } });
    await screen.findByDisplayValue('acme/a');
    expect(createBtn()).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Source pipeline'), { target: { value: 'pl-b' } });
    expect(createBtn()).toBeDisabled();
    await screen.findByText('Could not load the selected pipeline.');
    expect(createBtn()).toBeDisabled();
  });

  it('replaces a value that needs JSON escaping, in values only, without touching inserted placeholders', async () => {
    apiFn('createPipelineTemplate').mockResolvedValue({ success: true, data: {} });
    const source = pipeline('pl-c', 'acme/c', {
      props: { ...propsFor('acme/c'), vars: { greeting: 'say "hi" now', vars: 'vars' } },
    });
    open({ pipeline: source });
    await screen.findByDisplayValue('acme/c');
    fireEvent.click(screen.getByRole('button', { name: /Add input/ }));
    fireEvent.change(at(screen.getAllByLabelText('Input name'), 1), { target: { value: 'hello' } });
    fireEvent.change(at(screen.getAllByLabelText('Value to replace'), 1), { target: { value: 'say "hi"' } });
    fireEvent.click(screen.getByRole('button', { name: /Add input/ }));
    fireEvent.change(at(screen.getAllByLabelText('Input name'), 2), { target: { value: 'word' } });
    fireEvent.change(at(screen.getAllByLabelText('Value to replace'), 2), { target: { value: 'vars' } });
    fireEvent.click(createBtn());
    await waitFor(() => expect(apiFn('createPipelineTemplate')).toHaveBeenCalledTimes(1));
    const body = at(apiFn('createPipelineTemplate').mock.calls, 0)[0] as { props: Record<string, unknown> };
    expect(body.props.vars).toEqual({ greeting: '{{ vars.hello }} now', vars: '{{ vars.word }}' });
    expect(body.props.synth).toMatchObject({ source: { options: { repo: '{{ vars.repo }}' } } });
  });

  it('asks before discarding edited inputs, but not over the repository input it added itself', async () => {
    const { onClose } = open({ pipeline: A });
    await screen.findByDisplayValue('acme/a');
    fireEvent.click(screen.getByRole('button', { name: /Add input/ }));
    escape();
    expect(discardPrompt()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(at(screen.getAllByRole('button', { name: 'Remove input' }), 1));
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open while the create is in flight', async () => {
    apiFn('createPipelineTemplate').mockImplementation(never);
    const { onClose } = open({ pipeline: A });
    await screen.findByDisplayValue('acme/a');
    fireEvent.click(createBtn());
    await waitFor(() => expect(apiFn('createPipelineTemplate')).toHaveBeenCalled());
    escape();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('EditTemplateModal', () => {
  const TEMPLATE = {
    id: 't-1', orgId: 'org-1', createdBy: 'u1', createdAt: '2026-11-01T00:00:00Z', updatedBy: 'u2', updatedAt: '2026-11-02T00:00:00Z',
    name: 'node-service', description: '', keywords: [], category: 'backend', visibility: 'org', props: propsFor('acme/web'),
    inputs: [], lifecycle: 'production', isActive: true,
  };
  const open = () => {
    const onClose = jest.fn<AnyFn>();
    render(<EditTemplateModal template={TEMPLATE as never} canPublish onClose={onClose} onSaved={jest.fn<AnyFn>()} />);
    return { onClose };
  };
  const toLast = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    await screen.findByLabelText('Repository *');
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    await screen.findByRole('button', { name: '+ Add Stage' });
  };

  it('shows why the record did not load instead of an editable copy of the list row', async () => {
    apiFn('getPipelineTemplate').mockRejectedValue(new Error('template read failed'));
    open();
    expect(await screen.findByText(/template read failed/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Project *')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next/ })).toBeDisabled();
  });

  it('says when the reload after a conflict failed', async () => {
    apiFn('getPipelineTemplate').mockResolvedValueOnce({ success: true, data: { template: TEMPLATE } }).mockRejectedValueOnce(new Error('reload failed'));
    apiFn('updatePipelineTemplate').mockRejectedValueOnce(new ApiError('changed', 412, 'PRECONDITION_FAILED'));
    open();
    await screen.findByLabelText('Project *');
    await toLast();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByTestId('concurrency-conflict');
    fireEvent.click(screen.getByRole('button', { name: /reload/i }));
    expect(await screen.findByText(/reload failed/)).toBeInTheDocument();
  });

  it('a second save before the modal closes is based on the version the first one wrote', async () => {
    apiFn('getPipelineTemplate').mockResolvedValue({ success: true, data: { template: TEMPLATE } });
    apiFn('updatePipelineTemplate').mockResolvedValue({ success: true, data: { template: { ...TEMPLATE, updatedAt: '2026-11-03T00:00:00Z' } } });
    open();
    await screen.findByLabelText('Project *');
    await toLast();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByText('Template updated successfully!');
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiFn('updatePipelineTemplate')).toHaveBeenCalledTimes(2));
    expect(apiFn('updatePipelineTemplate').mock.calls.map((c) => (c[1] as { expectedUpdatedAt?: string }).expectedUpdatedAt))
      .toEqual(['2026-11-02T00:00:00Z', '2026-11-03T00:00:00Z']);
  });

  it('stays open while the save is in flight', async () => {
    apiFn('getPipelineTemplate').mockResolvedValue({ success: true, data: { template: TEMPLATE } });
    apiFn('updatePipelineTemplate').mockImplementation(never);
    const { onClose } = open();
    await screen.findByLabelText('Project *');
    await toLast();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiFn('updatePipelineTemplate')).toHaveBeenCalled());
    escape();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('EditPipelineModal', () => {
  it('says when the reload after a conflict failed, and stays open while saving', async () => {
    apiFn('getPipelineById').mockResolvedValueOnce({ success: true, data: { pipeline: A } }).mockRejectedValueOnce(new Error('reload failed'));
    let refuse: (err: Error) => void = () => {};
    apiFn('updatePipeline').mockImplementationOnce(() => new Promise((_res, rej) => { refuse = rej; }));
    const onClose = jest.fn<AnyFn>();
    render(<EditPipelineModal pipeline={A as never} canPublish onClose={onClose} onSaved={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Project *');
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    await screen.findByLabelText('Repository *');
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    await screen.findByRole('button', { name: '+ Add Stage' });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiFn('updatePipeline')).toHaveBeenCalled());
    escape();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { refuse(new ApiError('changed', 412, 'PRECONDITION_FAILED')); });
    await screen.findByTestId('concurrency-conflict');
    fireEvent.click(screen.getByRole('button', { name: /reload/i }));
    expect(await screen.findByText(/reload failed/)).toBeInTheDocument();
  });
});

describe('ImportTemplateModal', () => {
  const open = () => {
    const onClose = jest.fn<AnyFn>();
    render(<ImportTemplateModal canPublish onClose={onClose} onImported={jest.fn<AnyFn>()} />);
    return { onClose };
  };
  it('asks before discarding pasted JSON, and stays open while importing', async () => {
    apiFn('createPipelineTemplate').mockImplementation(never);
    const { onClose } = open();
    fireEvent.change(screen.getByLabelText('Template JSON'), { target: { value: '{"name":"n","props":{}}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(discardPrompt()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import template' }));
    await waitFor(() => expect(apiFn('createPipelineTemplate')).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  });
});

describe('BulkImportPipelinesModal', () => {
  it('asks before discarding pasted specs, but not once they were imported', async () => {
    apiFn('bulkCreatePipelines').mockResolvedValue({ success: true, data: { created: 1, updated: 0, failed: 0, errors: [], items: [{ index: 0, id: 'p1' }] } });
    const onClose = jest.fn<AnyFn>();
    render(<BulkImportPipelinesModal onClose={onClose} onImported={jest.fn<AnyFn>()} />);
    fireEvent.change(screen.getByLabelText('Pipeline specs (JSON)'), { target: { value: '[{"project":"a","props":{}}]' } });
    escape();
    expect(discardPrompt()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await screen.findByText('1 created');
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
