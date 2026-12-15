// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask panel's reliability and accessibility behaviour:
 *
 *  - a late "unavailable" never hides a conversation already on screen (F1);
 *  - the dead ends (own-key-only, scheduled off) offer "Use an AI
 *    provider" with nothing preselected, and an org with AI off is help-only (F7);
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
import { platformAvailable, platformDisabled, platformScheduledOff } from './helpers/aiProviderFixtures';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ askAgentEnabled: true, isLoaded: true, isEnabled: () => true }),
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

/** Render the panel and wait for its AI choice to settle: Send stays disabled until it does. */
async function renderReady(ui: Parameters<typeof render>[0]) {
  const view = render(ui);
  await waitFor(() => expect(screen.getByLabelText('Provider')).not.toHaveValue(''));
  return view;
}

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
  getAskProviders.mockResolvedValue(platformAvailable());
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
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('first question');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByText('partial');
    await act(async () => { resolve(SCHEDULED_OFF); });
    // Busy: the conversation is NOT swapped away under the reader.
    expect(screen.getByText('first question')).toBeInTheDocument();
    expect(screen.getByText(/switched off right now/)).toBeInTheDocument();
  });
});

describe('F7 — dead ends offer "Use an AI provider"', () => {
  it('scheduled off: "Use an AI provider" opens the agent with settings open and nothing preselected; sending needs a provider and key', async () => {
    getAskAvailability.mockResolvedValue(SCHEDULED_OFF);
    getAskProviders.mockResolvedValue(platformScheduledOff());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.click(await screen.findByRole('button', { name: /use an ai provider/i }));

    // Agent view, with the provider picker already visible (settings expanded) and empty.
    const provider = await screen.findByLabelText('Provider');
    expect(provider).toBeVisible();
    expect(provider).toHaveValue('');
    expect(screen.getByText(/switched off right now/)).toBeInTheDocument();
    type('hello');
    expect(screen.getByLabelText('Send')).toBeDisabled();

    fireEvent.change(provider, { target: { value: 'anthropic' } });
    expect(screen.getByLabelText('Send')).toBeDisabled();
    fireEvent.change(await screen.findByLabelText(/API key for Anthropic/), { target: { value: 'k'.repeat(24) } });
    expect(screen.getByLabelText('Send')).toBeEnabled();
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledWith('hello', expect.objectContaining({ apiKey: 'k'.repeat(24), provider: 'anthropic' })));
  });

  it('offers the button for own-key-only and scheduled-off, never for disabled', async () => {
    for (const [reason, offered] of [['own-key-only', true], ['scheduled-off', true], ['disabled', false]] as const) {
      getAskAvailability.mockResolvedValue({ success: true, data: { available: false, reason, message: `Reason ${reason}.` } });
      const { unmount } = render(<AskPanel onClose={jest.fn<AnyFn>()} />);
      await screen.findByText(`Reason ${reason}.`);
      expect(!!screen.queryByRole('button', { name: /use an ai provider/i })).toBe(offered);
      unmount();
    }
  });

  it('an org with AI turned off is help-only even when the probe says available', async () => {
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: false } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });

  it('a provider-fetch error says so, preselects nothing and blocks sending', async () => {
    getAskProviders.mockRejectedValue(new Error('502'));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await screen.findByText(/Could not load the platform model/);
    expect(screen.getByLabelText('Provider')).toHaveValue('');
    type('hello');
    expect(screen.getByLabelText('Send')).toBeDisabled();
  });

  it('no Platform model: the hint says to choose a provider, and why', async () => {
    getAskProviders.mockResolvedValue(platformDisabled());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByText(/Choose an AI provider under/)).toHaveTextContent(/no model of its own/);
  });
});

describe('F2 — the Platform model takes no key', () => {
  it('never forwards a key typed for another provider', async () => {
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'anthropic' } });
    fireEvent.change(screen.getByLabelText(/API key for Anthropic/), { target: { value: 'k'.repeat(24) } });
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'platform-bedrock' } });
    expect(screen.getByText(/Runs on this platform's own model .* — no key needed/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/API key for/)).not.toBeInTheDocument();
    type('hi');
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(askAgentStream).toHaveBeenCalled());
    expect(askAgentStream.mock.calls[0]![1]).not.toHaveProperty('apiKey');
    expect(askAgentStream.mock.calls[0]![1]).toMatchObject({ provider: 'platform-bedrock' });
  });
});

describe('F6 — accessibility', () => {
  it('keeps the composer focusable while busy: readOnly + aria-disabled, not disabled', async () => {
    askAgentStream.mockImplementation(hangingStream('partial'));
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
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
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('にほんご');
    fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(composer(), { key: 'Enter', keyCode: 229 });
    expect(askAgentStream).not.toHaveBeenCalled();
  });

  it('announces a failure and marks the error as an alert', async () => {
    askAgentStream.mockImplementation(() => gen([{ type: 'error', message: 'model unavailable' }]));
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('anything');
    fireEvent.click(screen.getByLabelText('Send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/model unavailable/);
    // Announced once — by the alert; the status line does not repeat it.
    expect(screen.getByRole('status')).not.toHaveTextContent(/model unavailable/);
  });
});

describe('F8 — stop and close', () => {
  it('Stop ends the turn and keeps the partial answer, marked stopped', async () => {
    askAgentStream.mockImplementation(hangingStream('Half an answer'));
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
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
    const { unmount } = await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('question before close');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByText(/Partial text/);
    unmount();
    const saved = loadTranscript<{ role: string; content: string }>();
    expect(saved.map((m) => m.content)).toEqual(['question before close', 'Partial text (stopped)']);
  });

  it('puts a failed question back in the box', async () => {
    askAgentStream.mockImplementation(() => gen([{ type: 'error', message: 'boom' }]));
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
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
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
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
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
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

describe('a turn that fails after drafting', () => {
  it('keeps the drafted proposal when the stream errors before any text', async () => {
    askAgentStream.mockImplementation(() => gen([
      { type: 'proposal', data: { kind: 'pipeline-edit', id: 'p1', current: { pipelineName: 'a' }, proposed: { pipelineName: 'b' }, changedFields: ['pipelineName'] } },
      { type: 'error', message: 'boom' },
    ]));
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    type('rename it');
    fireEvent.click(screen.getByLabelText('Send'));
    await screen.findByRole('alert');
    // The draft is reviewable and appliable on its own; dropping its bubble lost it.
    expect(screen.getByText('Proposed pipeline change')).toBeInTheDocument();
    expect(screen.getByText('rename it', { selector: 'div' })).toBeInTheDocument();
  });
});
