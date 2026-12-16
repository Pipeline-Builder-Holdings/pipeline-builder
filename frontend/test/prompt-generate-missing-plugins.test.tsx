// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The prompt tab shows the plugins its draft needs that the org does not have,
 * as the Git URL tab does: the stream's `missing-plugins` event becomes the
 * Referenced plugins panel, and "Create N placeholder plugins" creates exactly
 * the ticked names (`plugins:write`). A new generation starts the panel over.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import PromptGenerateTab from '@/components/pipeline/PromptGenerateTab';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const streamPipelineFromPrompt = jest.fn<AnyFn>();
const createMissingPlugins = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOwnQuotas: async () => ({ success: true, data: { quota: { quotas: {} } } }),
    getAIProviders: async () => require('./helpers/aiProviderFixtures').platformAvailable([{ id: 'm', name: 'M' }]),
    getAskProviders: async () => require('./helpers/aiProviderFixtures').platformDisabled(),
    getOrgAIConfig: async () => ({ data: { providers: {}, aiEnabled: true } }),
    getAskAvailability: async () => ({ success: true, data: { available: true } }),
    recordAiDraftOutcome: async () => ({ success: true }),
    streamPipelineFromPrompt: (...a: unknown[]) => streamPipelineFromPrompt(...a),
    createMissingPlugins: (...a: unknown[]) => createMissingPlugins(...a),
    isAuthenticated: () => false,
  },
}));

const PROPS = { project: 'demo', organization: 'acme', synth: { source: { type: 'github', options: { repo: 'acme/demo' } } }, stages: [] };
const PROPOSAL = { existing: ['node-build'], proposed: ['rust-lint', 'cargo-test'], refused: [{ name: 'trivy', error: 'a listed plugin' }] };

function streamWith(events: unknown[]) {
  streamPipelineFromPrompt.mockImplementation(async function* () { for (const e of events) yield e; });
}

async function generate() {
  fireEvent.change(await screen.findByLabelText('Describe your pipeline'), { target: { value: 'a rust pipeline' } });
  await waitFor(() => expect(screen.getByRole('button', { name: /Generate from prompt/ })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: /Generate from prompt/ }));
  await waitFor(() => expect(streamPipelineFromPrompt).toHaveBeenCalled());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ can: (p: string) => p === 'plugins:write' });
  createMissingPlugins.mockResolvedValue({ success: true, data: { created: ['rust-lint', 'cargo-test'], existing: [], builds: [] } });
});

describe('PromptGenerateTab — missing plugins', () => {
  it('shows the stream\'s missing-plugins proposal, and Create sends exactly the ticked names', async () => {
    streamWith([
      { type: 'done', data: { props: PROPS } },
      { type: 'checking-plugins', data: { plugins: ['node-build', 'rust-lint', 'cargo-test', 'trivy'] } },
      { type: 'missing-plugins', data: PROPOSAL },
    ]);
    render(<PromptGenerateTab />);
    await generate();
    expect(await screen.findByTestId('missing-plugins-proposal')).toHaveTextContent('rust-lint');
    expect(screen.getByText('trivy')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /cargo-test/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 placeholder plugin' }));
    await waitFor(() => expect(createMissingPlugins).toHaveBeenCalledWith(['rust-lint']));
    expect(await screen.findByText('Plugin status')).toBeInTheDocument();
    expect(screen.queryByTestId('missing-plugins-proposal')).not.toBeInTheDocument();
  });

  it('a new generation drops the previous proposal', async () => {
    streamWith([{ type: 'done', data: { props: PROPS } }, { type: 'missing-plugins', data: PROPOSAL }]);
    render(<PromptGenerateTab />);
    await generate();
    await screen.findByTestId('missing-plugins-proposal');
    streamWith([{ type: 'done', data: { props: PROPS } }]);
    fireEvent.click(screen.getByRole('button', { name: /Generate from prompt/ }));
    await waitFor(() => expect(streamPipelineFromPrompt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('missing-plugins-proposal')).not.toBeInTheDocument());
  });

  it('a draft still using a missing plugin blocks Create (the Check\'s problems), as on the Git URL tab', async () => {
    const usesRustLint = { ...PROPS, stages: [{ stageName: 'Lint', steps: [{ plugin: { name: 'rust-lint' } }] }] };
    streamWith([{ type: 'done', data: { props: usesRustLint } }, { type: 'missing-plugins', data: PROPOSAL }]);
    const onCheckDraft = jest.fn<AnyFn>();
    render(<PromptGenerateTab onCheckDraft={onCheckDraft} />);
    await generate();
    expect(await screen.findByText(/rust-lint.*doesn't exist/)).toBeInTheDocument();
    await waitFor(() => expect(onCheckDraft).toHaveBeenLastCalledWith(expect.objectContaining({ tabProblems: [expect.stringContaining('rust-lint')] })));
    // Created: nothing is missing any more.
    fireEvent.click(screen.getByRole('button', { name: 'Create 2 placeholder plugins' }));
    await waitFor(() => expect(screen.queryByText(/rust-lint.*doesn't exist/)).not.toBeInTheDocument());
    expect(onCheckDraft).toHaveBeenLastCalledWith(expect.objectContaining({ tabProblems: [] }));
  });

  it('a refined draft drops the proposal made for the draft it replaces', async () => {
    streamWith([{ type: 'done', data: { props: PROPS } }, { type: 'missing-plugins', data: PROPOSAL }]);
    render(<PromptGenerateTab />);
    await generate();
    await screen.findByTestId('missing-plugins-proposal');
    // The refined draft references no plugins: the server sends no missing-plugins event.
    streamWith([{ type: 'done', data: { props: { ...PROPS, project: 'demo2' } } }]);
    fireEvent.change(screen.getByLabelText('Refine'), { target: { value: 'drop the rust stages' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    await waitFor(() => expect(streamPipelineFromPrompt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('missing-plugins-proposal')).not.toBeInTheDocument());
  });
});
