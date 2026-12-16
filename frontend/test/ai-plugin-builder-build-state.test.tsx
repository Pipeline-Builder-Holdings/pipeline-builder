// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The AI plugin builder's build state after a deploy:
 *  - a new generation starts over: the previous deploy's failed-build message
 *    and build log no longer show beside the new draft;
 *  - a deploy that finished does not offer Deploy again while the modal waits
 *    out its close (a second click built the same plugin twice).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const deployGeneratedPlugin = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    deployGeneratedPlugin: (...a: unknown[]) => deployGeneratedPlugin(...a),
    getPluginAIProviders: () => Promise.resolve({}),
    streamPluginGeneration: jest.fn(),
  },
}));

const DONE = {
  config: { name: 'my-lint', version: '1.0.0', pluginType: 'CodeBuildStep', computeType: 'MEDIUM', keywords: [], installCommands: [], commands: ['npm run lint'] },
  dockerfile: 'FROM alpine:3.20',
};
jest.mock('@/hooks/useAiStreamGeneration', () => ({
  useAiStreamGeneration: () => ({
    generating: false, error: null, preview: null,
    setError: () => {}, setPreview: () => {},
    generate: async (run: { onDone: (d: unknown) => void }) => { run.onDone(DONE); },
  }),
}));
jest.mock('@/hooks/useAIProviders', () => ({
  useAIProviders: () => ({ loading: false, ready: true, aiDisabled: false, error: null, selectedProvider: 'p', selectedModel: 'm', credentials: {} }),
}));
jest.mock('@/hooks/useAIQuota', () => ({ useAIQuota: () => ({ quota: null, loaded: true, refresh: () => {} }) }));
jest.mock('@/hooks/useOwnQuota', () => ({ useOwnQuota: () => ({ quota: null, loaded: true, refresh: () => {} }) }));
jest.mock('@/hooks/useAiDraftOutcome', () => ({ useAiDraftOutcome: () => ({ offered: () => {}, accepted: () => {} }) }));
jest.mock('@/components/ui/AiProviderModelPicker', () => ({ AiProviderModelPicker: () => null }));
jest.mock('@/components/ui/AIQuotaHint', () => ({ AIQuotaHint: () => null }));
jest.mock('@/components/ui/AIServedBy', () => ({ AIServedBy: () => null }));

let buildStatus: 'building' | 'completed' | 'failed' = 'failed';
jest.mock('@/hooks/useBuildStatus', () => ({
  useBuildStatus: (requestId: string | null) => (requestId
    ? { status: buildStatus, events: [{ type: 'ERROR', message: 'docker build failed' }], lastEvent: { type: 'ERROR', message: 'docker build failed' } }
    : { status: 'idle', events: [], lastEvent: null }),
}));

import AIPluginBuilderTab from '../src/components/plugin/AIPluginBuilderTab';
import { ApiError } from '../src/lib/api/errors';

async function generateAndDeploy() {
  fireEvent.change(screen.getByLabelText('Describe your plugin'), { target: { value: 'a lint plugin' } });
  fireEvent.click(screen.getByRole('button', { name: /Generate Plugin/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Deploy Plugin/ }));
  await waitFor(() => expect(deployGeneratedPlugin).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  jest.clearAllMocks();
  deployGeneratedPlugin.mockResolvedValue({ success: true, statusCode: 202, data: { requestId: 'req-1' } });
});

describe('AIPluginBuilderTab — build state', () => {
  it('drops the previous failed build when a new draft is generated', async () => {
    buildStatus = 'failed';
    render(<AIPluginBuilderTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    await generateAndDeploy();
    expect((await screen.findAllByText('docker build failed')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Generate Plugin/ }));
    await waitFor(() => expect(screen.queryByText('docker build failed')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Deploy Plugin/ })).toBeEnabled();
  });

  it('does not offer Deploy again once the build finished', async () => {
    buildStatus = 'completed';
    render(<AIPluginBuilderTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    await generateAndDeploy();
    await screen.findByText(/deployed successfully/);
    expect(screen.getByRole('button', { name: /Deploy Plugin/ })).toBeDisabled();
  });
});

describe('AIPluginBuilderTab — editing the Dockerfile', () => {
  it('deploys the EDITED Dockerfile, and says the rules are checked again', async () => {
    render(<AIPluginBuilderTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    fireEvent.change(screen.getByLabelText('Describe your plugin'), { target: { value: 'a lint plugin' } });
    fireEvent.click(screen.getByRole('button', { name: /Generate Plugin/ }));
    const editor = await screen.findByLabelText('Generated Dockerfile');
    const fixed = 'FROM alpine:3.20\nUSER 1000:1000\n';
    fireEvent.change(editor, { target: { value: fixed } });
    expect(screen.getByTestId('dockerfile-edited')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Deploy Plugin/ }));
    await waitFor(() => expect(deployGeneratedPlugin).toHaveBeenCalledWith(expect.objectContaining({ dockerfile: fixed })));
  });

  it('a 422 PLUGIN_LINT_FAILED lists each broken rule and keeps the draft editable', async () => {
    deployGeneratedPlugin.mockRejectedValue(new ApiError('lint', 422, 'PLUGIN_LINT_FAILED', { violations: ['Dockerfile: the final stage sets no USER'] }));
    render(<AIPluginBuilderTab canPublish={false} onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);
    await generateAndDeploy();
    expect(await screen.findByText('Dockerfile: the final stage sets no USER')).toBeInTheDocument();
    expect(screen.getByLabelText('Generated Dockerfile')).toBeEnabled();
  });
});
