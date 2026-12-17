// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What one agent turn leaves in the transcript, and what the NEXT turn sends
 * back as history:
 *
 *  - every `proposal` event of a turn is kept as its own card, and each draft's
 *    outcome is tracked under its own draft id;
 *  - history never carries an empty turn, nor the panel's own "(stopped)" and
 *    "No answer was generated." markers;
 *  - a proposal-only turn is sent back as a one-line summary of its drafts, with
 *    no field value;
 *  - `tool-call` / `tool-error` events show what the assistant is doing
 *   ;
 *  - sources from several lookups in one turn are merged, one per chunk id.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { TEST_PROPOSAL_TOKEN } from './helpers/proposal-token';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { AskPanel } from '../src/components/ask/AskPanel';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const askAgentStream = jest.fn<AnyFn>();
const deployGeneratedPlugin = jest.fn<AnyFn>();
const createPipeline = jest.fn<AnyFn>();
const recordAiDraftOutcome = jest.fn<AnyFn>();
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { pipelines: () => {} } }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAskAvailability: async () => ({ success: true, data: { available: true } }),
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
    deployGeneratedPlugin: (...a: unknown[]) => deployGeneratedPlugin(...a),
    createPipeline: (...a: unknown[]) => createPipeline(...a),
    recordAiDraftOutcome: (...a: unknown[]) => recordAiDraftOutcome(...a),
  },
}));

async function* gen(events: Array<{ type: string; data?: unknown; draftId?: string; proposalToken?: string; code?: string; status?: number; message?: string }>) {
  for (const e of events) yield e;
}

const PLUGIN = {
  kind: 'plugin',
  config: { name: 'trivy-scan', version: '1.0.0', pluginType: 'CodeBuildStep', computeType: 'MEDIUM', commands: ['trivy image'] },
  dockerfile: 'FROM aquasec/trivy:0.58.0',
};
const PIPELINE = { kind: 'pipeline', props: { project: 'shop', pipelineName: 'shop-ci', synth: { plugin: { name: 'cdk-synth' } } } };
const DRAFT_1 = 'd'.repeat(32);
const DRAFT_2 = 'e'.repeat(32);

function ask(question: string) {
  fireEvent.change(screen.getByPlaceholderText(/Ask a question/i), { target: { value: question } });
  fireEvent.click(screen.getByLabelText('Send'));
}

async function renderReady() {
  const view = render(<AskPanel onClose={jest.fn<AnyFn>()} />);
  await screen.findByLabelText('Ask a question');
  return view;
}

/** The history the Nth turn (0-based) sent. */
const historyOf = (n: number) => (askAgentStream.mock.calls[n]?.[1] as { history: Array<{ role: string; content: string }> }).history;

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  mockAuthGuard({ can: () => true });
  recordAiDraftOutcome.mockResolvedValue({ success: true });
});

describe('every draft of a turn is kept', () => {
  it('a declined draft after a paid one: both cards render, and the paid one is not reported discarded', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: PLUGIN, draftId: DRAFT_1, proposalToken: TEST_PROPOSAL_TOKEN },
      { type: 'proposal', data: { kind: 'pipeline', error: 'This reply has used its 2 generations. Finish with the drafts you have.' } },
      { type: 'token', data: 'Here are the drafts.' },
      { type: 'done' },
    ]));
    await renderReady();
    ask('a plugin and a pipeline');
    expect(await screen.findByRole('button', { name: /Create plugin/i })).toBeInTheDocument();
    expect(screen.getByText(/used its 2 generations/)).toBeInTheDocument();
    expect(recordAiDraftOutcome).not.toHaveBeenCalled();
  });

  it('two paid drafts in one turn: both appliable, and each outcome is reported under its own draft id', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: PLUGIN, draftId: DRAFT_1, proposalToken: TEST_PROPOSAL_TOKEN },
      { type: 'proposal', data: PIPELINE, draftId: DRAFT_2, proposalToken: TEST_PROPOSAL_TOKEN },
      { type: 'done' },
    ]));
    deployGeneratedPlugin.mockResolvedValue({ success: true, data: { plugin: { id: 'pl1' } } });
    const { unmount } = await renderReady();
    ask('a plugin and a pipeline');
    await waitFor(() => expect(screen.getByRole('button', { name: /Create plugin/i })).toBeEnabled());
    expect(screen.getByRole('button', { name: /Create pipeline/i })).toBeInTheDocument();
    expect(recordAiDraftOutcome).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Create plugin/i }));
    await waitFor(() => expect(recordAiDraftOutcome).toHaveBeenCalledWith('agent', 'accepted', DRAFT_1));
    // The pipeline draft is still on screen and still pending.
    expect(screen.getByRole('button', { name: /Create pipeline/i })).toBeInTheDocument();
    unmount();
    await Promise.resolve();
    expect(recordAiDraftOutcome.mock.calls).toEqual([['agent', 'accepted', DRAFT_1], ['agent', 'discarded', DRAFT_2]]);
  });

  it('dismissing one draft leaves the other, and reports only the dismissed one', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: PLUGIN, draftId: DRAFT_1, proposalToken: TEST_PROPOSAL_TOKEN },
      { type: 'proposal', data: PIPELINE, draftId: DRAFT_2, proposalToken: TEST_PROPOSAL_TOKEN },
      { type: 'done' },
    ]));
    await renderReady();
    ask('a plugin and a pipeline');
    await screen.findByRole('button', { name: /Create pipeline/i });
    fireEvent.click(screen.getAllByRole('button', { name: /Dismiss/i })[0]!);
    expect(recordAiDraftOutcome.mock.calls).toEqual([['agent', 'discarded', DRAFT_1]]);
    expect(screen.queryByRole('button', { name: /Create plugin/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create pipeline/i })).toBeInTheDocument();
  });
});

describe('what the next turn sends back', () => {
  it('a turn that failed after its draft arrived leaves no empty turn in the next history', async () => {
    askAgentStream.mockReturnValueOnce(gen([
      { type: 'proposal', data: PLUGIN, draftId: DRAFT_1, proposalToken: TEST_PROPOSAL_TOKEN },
      { type: 'error', code: 'INTERNAL_ERROR', status: 500, message: 'boom' },
    ]));
    await renderReady();
    ask('a trivy plugin');
    await screen.findByRole('alert');
    askAgentStream.mockReturnValueOnce(gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    fireEvent.change(screen.getByPlaceholderText(/Ask a question/i), { target: { value: 'and now?' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    const history = historyOf(1);
    expect(history.every((t) => t.content.trim().length > 0)).toBe(true);
  });

  it('a proposal-only turn is sent back as a summary line of its drafts, with no field value', async () => {
    askAgentStream.mockReturnValueOnce(gen([{ type: 'proposal', data: PIPELINE, draftId: DRAFT_1, proposalToken: TEST_PROPOSAL_TOKEN }, { type: 'done' }]));
    await renderReady();
    ask('a pipeline for shop');
    await screen.findByRole('button', { name: /Create pipeline/i });
    askAgentStream.mockReturnValueOnce(gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    ask('add a test stage to that draft');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    const history = historyOf(1);
    expect(history).toHaveLength(2);
    expect(history[1]!.role).toBe('assistant');
    expect(history[1]!.content).toMatch(/Drafted for review: a pipeline/i);
    expect(history[1]!.content).not.toMatch(/No answer was generated/);
    expect(history[1]!.content).not.toContain('cdk-synth');
  });

  it('a draft\'s proposal token stays with its card: never stored with the transcript, never sent back as history', async () => {
    askAgentStream.mockReturnValueOnce(gen([{ type: 'proposal', data: PIPELINE, draftId: DRAFT_1, proposalToken: TEST_PROPOSAL_TOKEN }, { type: 'done' }]));
    await renderReady();
    ask('a pipeline for shop');
    await screen.findByRole('button', { name: /Create pipeline/i });
    askAgentStream.mockReturnValueOnce(gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    ask('and now?');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    await screen.findByText('ok');
    const stored = Object.keys(window.sessionStorage).map((k) => window.sessionStorage.getItem(k) ?? '').join('\n');
    expect(stored).toContain('a pipeline for shop');
    expect(stored).not.toContain(TEST_PROPOSAL_TOKEN);
    expect(JSON.stringify(historyOf(1))).not.toContain(TEST_PROPOSAL_TOKEN);
  });

  it('a stopped answer goes back without the "(stopped)" marker', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    askAgentStream.mockImplementationOnce(async function* () {
      yield { type: 'token', data: 'Partial answer' };
      await gate;
    });
    await renderReady();
    ask('long one');
    await screen.findByText('Partial answer');
    fireEvent.click(screen.getByLabelText('Stop'));
    release();
    await screen.findByText('Partial answer (stopped)');
    askAgentStream.mockReturnValueOnce(gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    ask('next');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    expect(historyOf(1)).toEqual([{ role: 'user', content: 'long one' }, { role: 'assistant', content: 'Partial answer' }]);
  });

  it('an answer that produced nothing goes back as no turn at all', async () => {
    askAgentStream.mockReturnValueOnce(gen([{ type: 'done' }]));
    await renderReady();
    ask('first');
    await screen.findByText('No answer was generated.');
    askAgentStream.mockReturnValueOnce(gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    ask('second');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    expect(historyOf(1)).toEqual([{ role: 'user', content: 'first' }]);
  });
});

describe('the bubble says what the assistant is doing', () => {
  it('names the tool while it runs, then says the step failed', async () => {
    let step: () => void = () => {};
    let gate = new Promise<void>((r) => { step = r; });
    askAgentStream.mockImplementationOnce(async function* () {
      yield { type: 'tool-call', data: { toolName: 'propose_pipeline' } };
      await gate;
      gate = new Promise<void>((r) => { step = r; });
      yield { type: 'tool-error', data: { toolName: 'propose_pipeline' } };
      await gate;
      yield { type: 'token', data: 'Sorry.' };
      yield { type: 'done' };
    });
    await renderReady();
    ask('a pipeline');
    expect(await screen.findByText(/Drafting a pipeline/i)).toBeInTheDocument();
    step();
    expect(await screen.findByText(/That step failed/i)).toBeInTheDocument();
    step();
    await screen.findByText('Sorry.');
    expect(screen.queryByText(/That step failed/i)).not.toBeInTheDocument();
  });
});

describe('sources from several lookups in one turn are merged', () => {
  it('keeps the first lookup\'s sources when a second arrives', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'sources', data: [{ id: 'a.md#x', doc: 'a.md', title: 'Alpha', url: 'docs/a#x' }] },
      { type: 'sources', data: [{ id: 'b.md#y', doc: 'b.md', title: 'Beta', url: 'docs/b#y' }] },
      { type: 'sources', data: [{ id: 'a.md#x', doc: 'a.md', title: 'Alpha', url: 'docs/a#x' }] },
      { type: 'token', data: 'Both.' },
      { type: 'done' },
    ]));
    await renderReady();
    ask('two lookups');
    await screen.findByText('Both.');
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.getAllByText('Alpha')).toHaveLength(1);
  });
});
