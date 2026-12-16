// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Git URL tab never loses a draft the person paid an AI call for, and a
 * long run can always be stopped:
 *  - a regeneration (or refinement) that fails, is cancelled or doesn't finish
 *    leaves the draft that was there before, and says so;
 *  - Regenerate over a draft edited in the review asks first;
 *  - Cancel is offered for the whole run, and a run that takes a while says so;
 *  - a refinement can be undone;
 *  - a URL edited away from the draft's repository says the draft is for the
 *    other one, Enter in the field generates, and a URL without a scheme on a
 *    known host is completed while anything else unparseable is refused inline.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { clearQueryCache } from '@/lib/query-cache';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));

import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';
import { platformAvailable, platformDisabled } from './helpers/aiProviderFixtures';

const GENERATED = {
  project: 'web', organization: 'acme',
  synth: { source: { type: 'github', options: { repo: 'acme/web' } }, plugin: { name: 'cdk-synth' } },
  stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'jest-runner' } }] }],
};
const ANALYZED = { owner: 'acme', repo: 'web', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', projectType: 'node', languages: {}, frameworks: [], packageManager: 'pnpm', hasDockerfile: false, hasCdkJson: true, description: '', inspected: true, visibility: 'public', filesRead: [] };

type Ev = { type: string; data?: unknown; message?: string; code?: string };
function stream(events: Ev[]) {
  return (async function* run() { for (const e of events) yield e; })();
}
/** A stream that yields `events`, then waits until its signal aborts. */
function hanging(events: Ev[]) {
  return (_url: string, _p: string, _m: string, opts: { signal?: AbortSignal }) => (async function* run() {
    for (const e of events) yield e;
    await new Promise<void>((resolve) => {
      if (opts?.signal?.aborted) resolve();
      opts?.signal?.addEventListener('abort', () => resolve());
    });
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  })();
}

function renderModal() {
  const onSubmit = jest.fn<AnyFn>().mockResolvedValue(undefined);
  render(<CreatePipelineModal isOpen onClose={jest.fn<AnyFn>()} onSubmit={onSubmit} createLoading={false} createError={null} createSuccess={null} canPublish />);
  return { onSubmit };
}

const generateButton = () => screen.getByRole('button', { name: /Generate from URL/ });

/** Generate a first draft for acme/web and wait for it to settle. */
async function firstDraft() {
  apiFn('streamPipelineFromUrl').mockImplementationOnce(() => stream([
    { type: 'analyzed', data: ANALYZED },
    { type: 'done', data: { props: GENERATED, description: 'Web pipeline', keywords: ['web'] } },
  ]));
  const view = renderModal();
  fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
  await waitFor(() => expect(generateButton()).toBeEnabled());
  fireEvent.click(generateButton());
  await screen.findByDisplayValue('web');
  await waitFor(() => expect(generateButton()).toBeEnabled());
  return view;
}

beforeEach(() => {
  resetApiMock();
  clearQueryCache();
  mockAuthGuard({ can: () => true });
  apiFn('getAIProviders').mockResolvedValue(platformAvailable([{ id: 'm1', name: 'M1' }]));
  apiFn('getAskProviders').mockResolvedValue(platformDisabled());
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
  apiFn('getPipelineIdentity').mockResolvedValue({ success: true, data: { organization: 'acme' } });
});

describe('a run that does not produce a draft keeps the one there was', () => {
  it('a regeneration that fails leaves the previous draft (and its review), says so, and it can still be created', async () => {
    const { onSubmit } = await firstDraft();
    apiFn('streamPipelineFromUrl').mockImplementationOnce(() => stream([{ type: 'error', message: 'The AI provider is busy' }]));
    fireEvent.click(generateButton());

    expect(await screen.findByText(/The AI provider is busy/)).toBeInTheDocument();
    expect(await screen.findByText(/kept the draft you had/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue('web')).toBeInTheDocument();
    expect(screen.getByText(/Generated configuration/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ project: 'web', stages: GENERATED.stages });
    expect(at(onSubmit.mock.calls, 0)[2]).toBe('Web pipeline');
  });

  it('a regeneration that ends with neither a result nor an error keeps the previous draft too', async () => {
    await firstDraft();
    apiFn('streamPipelineFromUrl').mockImplementationOnce(() => stream([{ type: 'analyzed', data: ANALYZED }]));
    fireEvent.click(generateButton());
    expect(await screen.findByText(/kept the draft you had/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue('web')).toBeInTheDocument();
  });

  it('a refinement that fails keeps the draft and its configuration on screen', async () => {
    await firstDraft();
    apiFn('streamPipelineFromPrompt').mockImplementationOnce(() => stream([{ type: 'error', message: 'Refinement failed upstream' }]));
    fireEvent.change(screen.getByLabelText('Refine'), { target: { value: 'add a lint stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    expect(await screen.findByText(/Refinement failed upstream/)).toBeInTheDocument();
    expect(screen.getByText(/Generated configuration/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('web')).toBeInTheDocument();
  });
});

describe('Regenerate over an edited draft', () => {
  it('asks before replacing a draft edited in the review; keeping it sends nothing', async () => {
    await firstDraft();
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'web-renamed' } });
    fireEvent.click(generateButton());
    expect(await screen.findByRole('dialog', { name: /Replace your edited draft/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my draft' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Replace your edited draft/ })).not.toBeInTheDocument());
    expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue('web-renamed')).toBeInTheDocument();

    apiFn('streamPipelineFromUrl').mockImplementationOnce(() => stream([{ type: 'done', data: { props: GENERATED } }]));
    fireEvent.click(generateButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Regenerate' , hidden: false }));
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
  });

  it('an unedited draft regenerates without asking', async () => {
    await firstDraft();
    apiFn('streamPipelineFromUrl').mockImplementationOnce(() => stream([{ type: 'done', data: { props: GENERATED } }]));
    fireEvent.click(generateButton());
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog', { name: /Replace your edited draft/ })).not.toBeInTheDocument();
  });
});

describe('a long run can be stopped', () => {
  it('Cancel is offered while it analyzes and generates, stops the run, and keeps the previous draft', async () => {
    await firstDraft();
    apiFn('streamPipelineFromUrl').mockImplementationOnce(hanging([{ type: 'analyzing' }, { type: 'partial', data: { stages: [{}] } }]));
    fireEvent.click(generateButton());
    const cancel = await screen.findByRole('button', { name: 'Cancel generation' });
    fireEvent.click(cancel);
    await waitFor(() => expect(generateButton()).toBeEnabled());
    expect(screen.getByDisplayValue('web')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel generation' })).not.toBeInTheDocument();
  });

  it('after twenty seconds the progress says it is still working, for how long, and that Cancel stops it', async () => {
    jest.useFakeTimers();
    try {
      apiFn('streamPipelineFromUrl').mockImplementationOnce(hanging([{ type: 'analyzing' }]));
      renderModal();
      fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
      await waitFor(() => expect(generateButton()).toBeEnabled());
      fireEvent.click(generateButton());
      await screen.findByRole('button', { name: 'Cancel generation' });
      expect(screen.queryByText(/Still working/)).not.toBeInTheDocument();
      await act(async () => { jest.advanceTimersByTime(21_000); });
      expect(screen.getByText(/Still working — 0:2\d/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel generation' }));
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a refinement replaces the missing-plugin proposal', () => {
  it('the refined draft\'s proposal replaces the old one, and one that references none clears it', async () => {
    apiFn('streamPipelineFromUrl').mockImplementationOnce(() => stream([
      { type: 'analyzed', data: ANALYZED },
      { type: 'done', data: { props: GENERATED } },
      { type: 'checking-plugins' },
      { type: 'missing-plugins', data: { existing: [], proposed: ['jest-runner'], refused: [] } },
    ]));
    renderModal();
    fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
    await waitFor(() => expect(generateButton()).toBeEnabled());
    fireEvent.click(generateButton());
    const proposal = await screen.findByTestId('missing-plugins-proposal');
    expect(within(proposal).getByText('jest-runner')).toBeInTheDocument();

    // The refinement references a different missing plugin: the proposal is the new draft's.
    apiFn('streamPipelineFromPrompt').mockImplementationOnce(() => stream([
      { type: 'done', data: { props: { ...GENERATED, stages: [{ stageName: 'Lint', steps: [{ plugin: { name: 'lint' } }] }] } } },
      { type: 'checking-plugins' },
      { type: 'missing-plugins', data: { existing: [], proposed: ['lint'], refused: [] } },
    ]));
    fireEvent.change(screen.getByLabelText('Refine'), { target: { value: 'swap the tests for a lint stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    await screen.findByRole('button', { name: 'Undo refinement' });
    await waitFor(() => expect(within(screen.getByTestId('missing-plugins-proposal')).getByText('lint')).toBeInTheDocument());
    expect(within(screen.getByTestId('missing-plugins-proposal')).queryByText('jest-runner')).not.toBeInTheDocument();

    // A refinement whose draft references nothing missing leaves no stale proposal.
    apiFn('streamPipelineFromPrompt').mockImplementationOnce(() => stream([{ type: 'done', data: { props: { ...GENERATED, stages: [] } } }]));
    fireEvent.change(screen.getByLabelText('Refine'), { target: { value: 'drop every stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    await waitFor(() => expect(screen.queryByTestId('missing-plugins-proposal')).not.toBeInTheDocument());
  });
});

describe('refinements can be undone', () => {
  it('Undo refinement puts back the draft as it was before', async () => {
    const { onSubmit } = await firstDraft();
    apiFn('streamPipelineFromPrompt').mockImplementationOnce(() => stream([{ type: 'done', data: { props: { ...GENERATED, stages: [] } } }]));
    fireEvent.change(screen.getByLabelText('Refine'), { target: { value: 'drop the test stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    const undo = await screen.findByRole('button', { name: 'Undo refinement' });
    fireEvent.click(undo);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo refinement' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ stages: GENERATED.stages });
  });
});

describe('the URL field', () => {
  it('editing the URL away from the draft\'s repository says which repository the draft is for', async () => {
    await firstDraft();
    expect(screen.queryByText(/This draft is for/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/api' } });
    expect(screen.getByText(/This draft is for acme\/web/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web.git' } });
    expect(screen.queryByText(/This draft is for/)).not.toBeInTheDocument();
  });

  it('Enter in the field generates; with nothing to generate from it does nothing', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([{ type: 'done', data: { props: GENERATED } }]));
    renderModal();
    const url = await screen.findByLabelText('Git repository URL');
    fireEvent.keyDown(url, { key: 'Enter' });
    expect(apiFn('streamPipelineFromUrl')).not.toHaveBeenCalled();
    fireEvent.change(url, { target: { value: 'https://github.com/acme/web' } });
    await waitFor(() => expect(generateButton()).toBeEnabled());
    fireEvent.keyDown(url, { key: 'Enter' });
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(1));
  });

  it('a URL without its scheme on a known host is completed; anything else unparseable is refused inline', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([{ type: 'done', data: { props: GENERATED } }]));
    renderModal();
    const url = await screen.findByLabelText('Git repository URL');
    fireEvent.change(url, { target: { value: 'acme web' } });
    expect(await screen.findByText(/full URL/)).toBeInTheDocument();
    expect(generateButton()).toBeDisabled();

    fireEvent.change(url, { target: { value: 'github.com/acme/web' } });
    expect(screen.queryByText(/full URL/)).not.toBeInTheDocument();
    await waitFor(() => expect(generateButton()).toBeEnabled());
    fireEvent.click(generateButton());
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(1));
    expect(at(apiFn('streamPipelineFromUrl').mock.calls, 0)[0]).toBe('https://github.com/acme/web');
  });
});
