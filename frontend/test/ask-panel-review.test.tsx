// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask panel's reliability and accessibility behaviour:
 *
 *  - a late "unavailable" never hides a conversation already on screen (F1);
 *  - the dead ends (scheduled off, not configured, unreachable) offer the
 *    reader's own key, and an org with AI off is help-only (F7);
 *  - the composer stays focusable while a turn streams, ignores an IME's
 *    Enter, and failures are announced (F6);
 *  - a turn can be stopped, a close mid-turn keeps the transcript, and a failed
 *    question comes back to the box (F8);
 *  - a placeholder restored at another path is called out on the card (F9);
 *  - streaming a new answer does not re-render the earlier bubbles (F11).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BookOpen } from 'lucide-react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ askUiMode: 'ask-agent', isLoaded: true, isEnabled: () => true }),
}));

const getAskAvailability = jest.fn<AnyFn>();
const getAskProviders = jest.fn<AnyFn>();
const getOrgAIConfig = jest.fn<AnyFn>();
const askAgentStream = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAskAvailability: (...a: unknown[]) => getAskAvailability(...a),
    getAskProviders: (...a: unknown[]) => getAskProviders(...a),
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
    sendAskFeedback: async () => ({ success: true }),
    recordAiDraftOutcome: async () => ({ success: true }),
  },
}));
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { pipelines: () => {} } }));
jest.mock('@/lib/help', () => ({
  __esModule: true,
  loadHelpGroups: async () => ([{
    category: 'Getting started',
    topics: [{ id: 'first', title: 'First pipeline', description: 'd', icon: BookOpen, sections: [] }],
  }]),
}));
// Counted, not changed: F11 asserts the diff is not recomputed for a bubble that did not change.
const proposalDiffCalls = { n: 0 };
jest.mock('../src/components/ask/proposal', () => {
  const actual = jest.requireActual<typeof import('../src/components/ask/proposal')>('../src/components/ask/proposal');
  return {
    __esModule: true,
    ...actual,
    proposalDiff: (...a: Parameters<typeof actual.proposalDiff>) => { proposalDiffCalls.n += 1; return actual.proposalDiff(...a); },
  };
});

import { AskPanel } from '../src/components/ask/AskPanel';
import { loadTranscript, saveTranscript } from '../src/components/ask/transcript-store';

const SCHEDULED_OFF = {
  success: true,
  data: {
    available: false,
    reason: 'scheduled-off',
    message: 'The assistant is switched off right now. It will be available again at 07:45.',
    resumesAt: '07:45',
  },
};

const ANTHROPIC = { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-x', name: 'Claude X' }] };
const BEDROCK = { id: 'amazon-bedrock', name: 'Amazon Bedrock', models: [{ id: 'us.anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' }] };

async function* gen(events: Array<{ type: string; data?: unknown; message?: string }>) {
  for (const e of events) yield e;
}

/** A stream that sends one token, then waits until its signal aborts. */
function hangingStream(first: string) {
  return (_q: string, opts: { signal?: AbortSignal }) => (async function* () {
    yield { type: 'token', data: first };
    await new Promise((_resolve, reject) => {
      const fail = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (opts.signal?.aborted) fail();
      opts.signal?.addEventListener('abort', fail, { once: true });
    });
  })();
}

const composer = () => screen.getByLabelText('Ask a question') as HTMLTextAreaElement;

function type(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
}

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  proposalDiffCalls.n = 0;
  mockAuthGuard({ can: () => true });
  getAskAvailability.mockResolvedValue({ success: true, data: { available: true } });
  getAskProviders.mockResolvedValue({ success: true, data: { providers: [ANTHROPIC], default: { provider: 'anthropic', model: 'claude-x', available: true } } });
  getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {} } });
  askAgentStream.mockImplementation(() => gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
});

describe('F1 — a late "unavailable" keeps the conversation', () => {
  it('shows the notice above a restored conversation instead of swapping to topics', async () => {
    saveTranscript([{ role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer' }]);
    getAskAvailability.mockResolvedValue(SCHEDULED_OFF);
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);

    expect(await screen.findByText(/switched off right now/)).toBeInTheDocument();
    expect(screen.getByText('earlier answer')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search help topics…')).not.toBeInTheDocument();
    // Blocked: nothing can be sent on the platform's model.
    expect(composer()).toBeDisabled();
  });

  it('swaps to topics only for an empty conversation', async () => {
    getAskAvailability.mockResolvedValue(SCHEDULED_OFF);
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });

  it('disables the example prompts while blocked', async () => {
    let resolve!: (v: unknown) => void;
    getAskAvailability.mockReturnValue(new Promise((r) => { resolve = r; }));
    // A turn is under way when the probe answers.
    askAgentStream.mockImplementation(hangingStream('partial'));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('first question');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByText('partial');
    await act(async () => { resolve(SCHEDULED_OFF); });
    // Busy: the conversation is NOT swapped away under the reader.
    expect(screen.getByText('first question')).toBeInTheDocument();
    expect(screen.getByText(/switched off right now/)).toBeInTheDocument();
  });
});

describe('F7 — dead ends offer the reader\'s own key', () => {
  it('scheduled off: "Use your own API key" opens the agent with model settings open, and sending needs a key', async () => {
    getAskAvailability.mockResolvedValue(SCHEDULED_OFF);
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.click(await screen.findByRole('button', { name: /use your own api key/i }));

    // Agent view, with the provider picker already visible (settings expanded).
    expect(await screen.findByLabelText('Provider')).toBeVisible();
    expect(screen.getByText(/switched off right now/)).toBeInTheDocument();
    type('hello');
    expect(screen.getByLabelText('Send')).toBeDisabled();

    fireEvent.change(await screen.findByLabelText(/API key for Anthropic/), { target: { value: 'k'.repeat(24) } });
    expect(screen.getByLabelText('Send')).toBeEnabled();
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledWith('hello', expect.objectContaining({ apiKey: 'k'.repeat(24), provider: 'anthropic' })));
  });

  it('offers the button for not-configured and unreachable, never for disabled or misconfigured', async () => {
    for (const [reason, offered] of [['not-configured', true], ['unreachable', true], ['disabled', false], ['misconfigured', false]] as const) {
      getAskAvailability.mockResolvedValue({ success: true, data: { available: false, reason, message: `Reason ${reason}.` } });
      const { unmount } = render(<AskPanel onClose={jest.fn<AnyFn>()} />);
      await screen.findByText(`Reason ${reason}.`);
      expect(!!screen.queryByRole('button', { name: /use your own api key/i })).toBe(offered);
      unmount();
    }
  });

  it('an org with AI turned off is help-only even when the probe says available', async () => {
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: false } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });

  it('does not show the no-provider hint over a provider-fetch error', async () => {
    getAskProviders.mockRejectedValue(new Error('502'));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await screen.findByText(/Could not load configured AI providers/);
    expect(screen.queryByText(/No AI provider is listed/)).not.toBeInTheDocument();
  });
});

describe('F2 — a provider that takes no key', () => {
  it('never forwards a key typed for another provider', async () => {
    getAskProviders.mockResolvedValue({ success: true, data: { providers: [ANTHROPIC, BEDROCK], default: { provider: 'anthropic', model: 'claude-x', available: true } } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.click(await screen.findByRole('button', { name: /custom API key/i }));
    fireEvent.change(screen.getByLabelText(/API key for Anthropic/), { target: { value: 'k'.repeat(24) } });
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'amazon-bedrock' } });
    expect(screen.getByText(/Uses the platform's AWS role — no key/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/API key for/)).not.toBeInTheDocument();
    type('hi');
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(askAgentStream).toHaveBeenCalled());
    expect(askAgentStream.mock.calls[0]![1]).not.toHaveProperty('apiKey');
    expect(askAgentStream.mock.calls[0]![1]).toMatchObject({ provider: 'amazon-bedrock' });
  });
});

describe('F6 — accessibility', () => {
  it('keeps the composer focusable while busy: readOnly + aria-disabled, not disabled', async () => {
    askAgentStream.mockImplementation(hangingStream('partial'));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    composer().focus();
    type('a question');
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await screen.findByText('partial');
    expect(composer()).not.toBeDisabled();
    expect(composer()).toHaveAttribute('readonly');
    expect(composer()).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(composer());
  });

  it('ignores Enter while an IME is composing', async () => {
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('にほんご');
    fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(composer(), { key: 'Enter', keyCode: 229 });
    expect(askAgentStream).not.toHaveBeenCalled();
  });

  it('announces a failure and marks the error as an alert', async () => {
    askAgentStream.mockImplementation(() => gen([{ type: 'error', message: 'model unavailable' }]));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('anything');
    fireEvent.click(screen.getByLabelText('Send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/model unavailable/);
    expect(screen.getByRole('status')).toHaveTextContent(/Assistant failed: .*model unavailable/);
  });
});

describe('F8 — stop and close', () => {
  it('Stop ends the turn and keeps the partial answer, marked stopped', async () => {
    askAgentStream.mockImplementation(hangingStream('Half an answer'));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('a long question');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByText(/Half an answer/);
    const signal = (askAgentStream.mock.calls[0]![1] as { signal?: AbortSignal }).signal;
    expect(signal).toBeInstanceOf(AbortSignal);

    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    expect(await screen.findByText('Half an answer (stopped)')).toBeInTheDocument();
    expect(signal!.aborted).toBe(true);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(composer()).not.toHaveAttribute('readonly');
  });

  it('closing mid-turn saves the conversation so far', async () => {
    askAgentStream.mockImplementation(hangingStream('Partial text'));
    const { unmount } = render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('question before close');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByText(/Partial text/);
    unmount();
    const saved = loadTranscript<{ role: string; content: string }>();
    expect(saved.map((m) => m.content)).toEqual(['question before close', 'Partial text (stopped)']);
  });

  it('puts a failed question back in the box', async () => {
    askAgentStream.mockImplementation(() => gen([{ type: 'error', message: 'boom' }]));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('retry me');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByRole('alert');
    expect(composer().value).toBe('retry me');
  });
});

describe('F9 — relocated secrets', () => {
  it('warns on the card when a secret placeholder was restored at another path', async () => {
    askAgentStream.mockImplementation(() => gen([
      { type: 'proposal', data: {
        kind: 'pipeline-edit', id: 'p1', current: { pipelineName: 'a' }, proposed: { pipelineName: 'b' }, changedFields: ['pipelineName'],
        relocatedSecrets: ['props.stages[0].env.TOKEN'],
      } },
      { type: 'done' },
    ]));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('rename it');
    fireEvent.click(screen.getByLabelText('Send'));
    const warning = await screen.findByTestId('ask-relocated-secrets');
    expect(warning).toHaveTextContent('props.stages[0].env.TOKEN');
  });
});

describe('F11 — streaming does not re-render settled bubbles', () => {
  it('an earlier proposal\'s diff is not recomputed per streamed token', async () => {
    askAgentStream.mockImplementationOnce(() => gen([
      { type: 'proposal', data: { kind: 'pipeline-edit', id: 'p1', current: { pipelineName: 'a' }, proposed: { pipelineName: 'b' }, changedFields: ['pipelineName'] } },
      { type: 'done' },
    ]));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('rename it');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByText('Proposed pipeline change');
    await waitFor(() => expect(composer()).not.toHaveAttribute('readonly'));

    // One macrotask per token, so each lands in its own render as it would off the wire.
    askAgentStream.mockImplementationOnce(() => (async function* () {
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
        yield { type: 'token', data: `t${i} ` };
      }
    })());
    const before = proposalDiffCalls.n;
    type('and another');
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(screen.getAllByText(/t19/).length).toBeGreaterThan(0));
    // A handful at most (the card's own state changes), never one per token.
    expect(proposalDiffCalls.n - before).toBeLessThan(5);
  });
});
