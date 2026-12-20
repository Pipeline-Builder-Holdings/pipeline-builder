// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create tabs keep what the person made:
 *  - From prompt and the AI plugin builder put the previous draft back when a
 *    regeneration produces nothing, and ask before replacing an edited one (as
 *    the Git URL tab does);
 *  - the plugin wizard never saves one plugin's values onto another after a
 *    failed load, and can't save again while its success message shows;
 *  - the create-plugin dialog asks before a tab switch or a close discards a
 *    typed plugin.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { clearQueryCache } from '@/lib/query-cache';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'u1', organizationId: 'org-1', isSuperAdmin: false } })));
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));
jest.mock('@/hooks/useBuildStatus', () => ({ useBuildStatus: () => ({ status: 'idle', events: [], lastEvent: null }) }));
jest.mock('@/hooks/useSessionAssurance', () => ({ __esModule: true, useSessionAssurance: () => 2 }));
jest.mock('@/components/pipeline/DeployPipelinePanel', () => ({ __esModule: true, DeployPipelinePanel: () => null }));

import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';
import AIPluginBuilderTab from '@/components/plugin/AIPluginBuilderTab';
import WizardPluginTab from '@/components/plugin/WizardPluginTab';
import CreatePluginModal from '@/components/plugin/CreatePluginModal';
import { platformAvailable } from './helpers/aiProviderFixtures';

type Ev = { type: string; data?: unknown; message?: string };
const stream = (events: Ev[]) => (async function* run() { for (const e of events) yield e; })();

beforeEach(() => {
  resetApiMock();
  clearQueryCache();
  mockAuthGuard({ can: () => true });
  apiFn('getAIProviders').mockResolvedValue(platformAvailable([{ id: 'm1', name: 'M1' }]));
  apiFn('getPluginAIProviders').mockResolvedValue(platformAvailable([{ id: 'm1', name: 'M1' }]));
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
  apiFn('getPipelineIdentity').mockResolvedValue({ success: true, data: { organization: 'acme' } });
});

describe('From prompt', () => {
  const DRAFT = {
    project: 'web', organization: 'acme',
    synth: { source: { type: 'github', options: { repo: 'acme/web' } }, plugin: { name: 'cdk-synth' } },
    stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'jest-runner' } }] }],
  };
  const button = () => screen.getByRole('button', { name: /Generate from prompt/ });
  async function firstDraft() {
    apiFn('streamPipelineFromPrompt').mockImplementationOnce(() => stream([{ type: 'done', data: { props: DRAFT, description: 'd', keywords: [] } }]));
    render(<CreatePipelineModal isOpen onClose={jest.fn<AnyFn>()} onSubmit={jest.fn<AnyFn>()} createLoading={false} createError={null} createSuccess={null} canPublish initialTab="prompt" />);
    fireEvent.change(await screen.findByLabelText('Describe your pipeline'), { target: { value: 'Test a Node app' } });
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());
    await screen.findByDisplayValue('web');
    await waitFor(() => expect(button()).toBeEnabled());
  }

  it('a regeneration that fails keeps the draft there was, and says so', async () => {
    await firstDraft();
    apiFn('streamPipelineFromPrompt').mockImplementationOnce(() => stream([{ type: 'error', message: 'The AI provider is busy' }]));
    fireEvent.click(button());
    expect(await screen.findByText(/The AI provider is busy/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('web')).toBeInTheDocument();
    expect(screen.getByText(/kept the draft you had/i)).toBeInTheDocument();
  });

  it('asks before replacing a draft edited in the review', async () => {
    await firstDraft();
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'web-renamed' } });
    fireEvent.click(button());
    expect(await screen.findByText('Replace your edited draft?')).toBeInTheDocument();
    expect(apiFn('streamPipelineFromPrompt')).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect(screen.getByDisplayValue('web-renamed')).toBeInTheDocument();
  });
});

describe('AI plugin builder', () => {
  const DONE = {
    config: { name: 'my-lint', version: '1.0.0', pluginType: 'CodeBuildStep', computeType: 'MEDIUM', keywords: [], installCommands: [], commands: ['npm run lint'] },
    dockerfile: 'FROM alpine:3.20',
  };
  const button = () => screen.getByRole('button', { name: /Generate Plugin/ });
  async function firstDraft() {
    apiFn('streamPluginGeneration').mockImplementationOnce(() => stream([{ type: 'done', data: DONE }]));
    render(<AIPluginBuilderTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    fireEvent.change(await screen.findByLabelText('Describe your plugin'), { target: { value: 'a lint plugin' } });
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());
    await screen.findByLabelText('Generated Dockerfile');
    await waitFor(() => expect(button()).toBeEnabled());
  }

  it('asks before regenerating over an edited Dockerfile, and a failed run puts it back', async () => {
    await firstDraft();
    fireEvent.change(screen.getByLabelText('Generated Dockerfile'), { target: { value: 'FROM alpine:3.20\nUSER 1000' } });
    fireEvent.click(button());
    expect(await screen.findByText('Replace your edited draft?')).toBeInTheDocument();
    expect(apiFn('streamPluginGeneration')).toHaveBeenCalledTimes(1);

    apiFn('streamPluginGeneration').mockImplementationOnce(() => stream([{ type: 'error', message: 'provider busy' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(await screen.findByText(/provider busy/)).toBeInTheDocument();
    expect(screen.getByLabelText('Generated Dockerfile')).toHaveValue('FROM alpine:3.20\nUSER 1000');
    expect(screen.getByTestId('dockerfile-edited')).toBeInTheDocument();
  });
});

describe('Plugin wizard, editing', () => {
  const plugin = (id: string, name: string) => ({
    id, name, version: '1.0.0', orgId: 'org-1', visibility: 'org', createdBy: 'u1', pluginType: 'CodeBuildStep', computeType: 'MEDIUM',
    commands: ['run'], keywords: [], description: `${name} description`, isActive: true, isDefault: false, updatedAt: '2026-01-01T00:00:00Z',
  });
  const A = plugin('p-a', 'lint-a');
  const B = plugin('p-b', 'lint-b');
  const pick = (id: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Plugin' }), { target: { value: id } });

  beforeEach(() => {
    apiFn('listPlugins').mockResolvedValue({ success: true, data: { plugins: [A, B] } });
    apiFn('updatePlugin').mockResolvedValue({ success: true });
  });

  it('a plugin that failed to load is never saved with the previous one\'s values', async () => {
    apiFn('getPluginById').mockResolvedValueOnce({ success: true, data: { plugin: A } }).mockRejectedValueOnce(new Error('read failed'));
    render(<WizardPluginTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByText('Edit existing'));
    await screen.findByRole('option', { name: /lint-a/ });
    pick('p-a');
    expect(await screen.findByDisplayValue('lint-a description')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Plugin' })).toBeEnabled());
    pick('p-b');
    expect(await screen.findByText(/read failed/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('lint-a description')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save changes/ })).not.toBeInTheDocument();
  });

  it('cannot be saved again while the success message shows', async () => {
    apiFn('getPluginById').mockResolvedValue({ success: true, data: { plugin: A } });
    render(<WizardPluginTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByText('Edit existing'));
    await screen.findByRole('option', { name: /lint-a/ });
    pick('p-a');
    await screen.findByDisplayValue('lint-a description');
    await waitFor(() => expect(screen.getByRole('button', { name: /Save changes/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await screen.findByText(/updated successfully/);
    expect(screen.getByRole('button', { name: /Save changes/ })).toBeDisabled();
  });
});

describe('Create plugin dialog', () => {
  it('asks before a tab switch or a close discards a typed plugin', async () => {
    const onClose = jest.fn<AnyFn>();
    render(<CreatePluginModal canPublish={false} onClose={onClose} onCreated={jest.fn<AnyFn>()} initialTab="wizard" />);
    fireEvent.change(screen.getByPlaceholderText('my-linter'), { target: { value: 'typed-name' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByPlaceholderText('my-linter')).toHaveValue('typed-name');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));

    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Select a file')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
