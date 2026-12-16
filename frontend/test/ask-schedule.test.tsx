// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's own schedule (`ASK_AGENT_SCHEDULE_*`), apart from the Platform model's:
 *
 *  - Outside Ask's window (`ask-scheduled-off`) the drawer opens on help topics
 *    with the window's message; no provider or key opens the question box (Ask
 *    answers only with the Platform model).
 *  - While the drawer is open it re-reads availability at the next window edge
 *    (`closesAt` while open, `resumesAt` while closed). When Ask closes mid
 *    session Send is blocked, and a turn already streaming finishes.
 *  - A turn refused with 503 `ASK_SCHEDULED_OFF` or `ASK_DISABLED` says so (no
 *    "try again", no "choose a provider") and re-reads availability, so the
 *    drawer follows.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BookOpen } from 'lucide-react';
import { ApiError } from '../src/lib/api/errors';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ askAgentEnabled: true, isLoaded: true, isEnabled: () => true }),
}));

const getAskAvailability = jest.fn<AnyFn>();
const askAgentStream = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAskAvailability: (...a: unknown[]) => getAskAvailability(...a),
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
    getOwnQuotas: async () => ({ success: true, data: null }),
  },
}));
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { pipelines: () => {} } }));
jest.mock('@/lib/help', () => ({
  __esModule: true,
  loadHelpGroups: async () => ([{
    category: 'Getting started',
    topics: [{ id: 'first-pipeline', title: 'Create your first pipeline', description: 'd', icon: BookOpen, sections: [] }],
  }]),
}));

import { AskPanel } from '../src/components/ask/AskPanel';
import { formatAIError } from '../src/lib/ai-errors';

const ASK_OFF_MESSAGE = 'Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00';
const askClosed = (resumesAt = '2099-01-07T13:00:00.000Z') => ({
  success: true,
  data: { available: false, reason: 'ask-scheduled-off', message: ASK_OFF_MESSAGE, resumesAt },
});
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
});

describe('Ask outside its own window', () => {
  it('opens on help topics with the message, and offers no "Use an AI provider"', async () => {
    getAskAvailability.mockResolvedValue(askClosed());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByText(ASK_OFF_MESSAGE)).toBeInTheDocument();
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /use an ai provider/i })).not.toBeInTheDocument();
  });
});

describe('Ask window edges while the drawer is open', () => {
  it('re-reads availability when the window closes (closesAt), and turns to help topics', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: true, closesAt: soon(300) } })
      .mockResolvedValue(askClosed());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByLabelText('Ask a question')).toBeInTheDocument();
    expect(await screen.findByText(ASK_OFF_MESSAGE, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(getAskAvailability).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });

  it('re-reads availability when the window opens again (resumesAt), and offers the question box', async () => {
    getAskAvailability
      .mockResolvedValueOnce(askClosed(soon(300)))
      .mockResolvedValue({ success: true, data: { available: true } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByText(ASK_OFF_MESSAGE)).toBeInTheDocument();
    expect(await screen.findByLabelText('Ask a question', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(getAskAvailability).toHaveBeenCalledTimes(2);
  });

  it('closing mid-turn: the streaming answer finishes, then Send is blocked with the notice', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: true, closesAt: soon(300) } })
      .mockResolvedValue(askClosed());
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    askAgentStream.mockImplementation(() => (async function* turn() {
      yield { type: 'token', data: 'Open Settings, ' };
      await gate;
      yield { type: 'token', data: 'then Authentication.' };
    })());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    const box = await screen.findByLabelText('Ask a question');
    fireEvent.change(box, { target: { value: 'How do I set up SSO?' } });
    fireEvent.click(screen.getByLabelText('Send'));
    expect(await screen.findByText(/Open Settings,/)).toBeInTheDocument();

    // The window closes while the turn streams: the notice appears, the turn goes on.
    expect(await screen.findByText(ASK_OFF_MESSAGE, {}, { timeout: 4000 })).toBeInTheDocument();
    release();
    expect(await screen.findByText('Open Settings, then Authentication.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Ask a question')).toBeDisabled());
    expect(screen.getByLabelText('Send')).toBeDisabled();
  });
});

describe('a re-read at a window edge', () => {
  it('that fails, fails open: the question box comes back rather than staying closed', async () => {
    getAskAvailability
      .mockResolvedValueOnce(askClosed(soon(300)))
      .mockRejectedValue(new Error('502 Bad Gateway'));
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByText(ASK_OFF_MESSAGE)).toBeInTheDocument();
    expect(await screen.findByLabelText('Ask a question', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(getAskAvailability).toHaveBeenCalledTimes(2);
  });
});

describe('a turn refused with ASK_SCHEDULED_OFF', () => {
  it('says why without "try again" or "choose a provider", and re-reads availability', async () => {
    getAskAvailability.mockResolvedValueOnce({ success: true, data: { available: true } }).mockResolvedValue(askClosed());
    askAgentStream.mockImplementation(() => (async function* refused() {
      yield { type: 'error', code: 'ASK_SCHEDULED_OFF', status: 503, message: ASK_OFF_MESSAGE, details: { resumesAt: '2099-01-07T13:00:00.000Z' } };
    })());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.change(await screen.findByLabelText('Ask a question'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(getAskAvailability).toHaveBeenCalledTimes(2));
    expect(await screen.findAllByText(new RegExp(ASK_OFF_MESSAGE))).not.toHaveLength(0);
    expect(screen.queryByText(/try again|choose an ai provider/i)).not.toBeInTheDocument();
  });

  it('formats the refusal from its message, or from details.resumesAt without one', () => {
    expect(formatAIError(new ApiError(ASK_OFF_MESSAGE, 503, 'ASK_SCHEDULED_OFF'), 'fallback')).toBe(`${ASK_OFF_MESSAGE}.`);
    const bare = formatAIError(new ApiError('', 503, 'ASK_SCHEDULED_OFF', { resumesAt: '2099-01-07T13:00:00.000Z' }), 'fallback');
    expect(bare).toMatch(/^Ask is off right now\. Ask is back /);
    expect(bare).not.toMatch(/try again|provider/i);
  });
});

describe('a turn refused with ASK_DISABLED (Ask off, or no Platform model)', () => {
  const NO_MODEL = 'The assistant answers only with the platform model, which this deployment does not have. The help topics cover the same material.';

  it('says why without "try again" or "choose a provider", and re-reads availability into help topics', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: true } })
      .mockResolvedValue({ success: true, data: { available: false, reason: 'platform-model-disabled', message: NO_MODEL } });
    askAgentStream.mockImplementation(() => (async function* refused() {
      yield { type: 'error', code: 'ASK_DISABLED', status: 503, message: NO_MODEL };
    })());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.change(await screen.findByLabelText('Ask a question'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(getAskAvailability).toHaveBeenCalledTimes(2));
    expect(await screen.findAllByText(/answers only with the platform model/)).not.toHaveLength(0);
    expect(screen.queryByText(/try again|choose an ai provider/i)).not.toBeInTheDocument();
  });

  it('formats the refusal from its message, never as a busy provider', () => {
    expect(formatAIError(new ApiError(NO_MODEL, 503, 'ASK_DISABLED'), 'fallback')).toBe(NO_MODEL);
    const bare = formatAIError(new ApiError('', 503, 'ASK_DISABLED'), 'fallback');
    expect(bare).toMatch(/help topics/);
    expect(bare).not.toMatch(/try again|provider/i);
  });
});

// ASK-PLAT review: the Platform model's own window edge, the org's AI switch
// turning off mid-session, a deployment with no Platform model, and the notices
// a screen reader hears.

const PM_OFF_MESSAGE = 'The platform model runs 07:45-17:00 EST on weekdays and is off right now; back Monday at 07:45 EST';

describe('the Platform model\'s window closing while the drawer is open (ASK-PLAT-1)', () => {
  it('re-reads at the closesAt availability carries, and turns to help topics with the Platform model\'s message', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: true, closesAt: soon(300) } })
      .mockResolvedValue({ success: true, data: { available: false, reason: 'scheduled-off', message: PM_OFF_MESSAGE, resumesAt: '2099-01-05T12:45:00.000Z' } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByLabelText('Ask a question')).toBeInTheDocument();
    expect(await screen.findByText(PM_OFF_MESSAGE, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(getAskAvailability).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });
});

describe('a turn refused with AI_DISABLED (ASK-PLAT-4)', () => {
  const ORG_OFF = 'AI features are turned off for this organization.';

  it('re-reads availability, so the drawer follows the switch: help topics, and the header says why', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: true } })
      .mockResolvedValue({ success: true, data: { available: false, reason: 'disabled', message: ORG_OFF } });
    askAgentStream.mockImplementation(() => (async function* refused() {
      yield { type: 'error', code: 'AI_DISABLED', status: 403, message: ORG_OFF };
    })());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.change(await screen.findByLabelText('Ask a question'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(getAskAvailability).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/AI is turned off for this organization · help topics/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });
});

describe('a deployment with no Platform model is help topics only, like Ask turned off', () => {
  const NO_MODEL = 'The assistant answers only with the platform model, which this deployment does not have.';

  it('opens on help topics with no outage notice', async () => {
    getAskAvailability.mockResolvedValue({ success: true, data: { available: false, reason: 'platform-model-disabled', message: NO_MODEL } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByText(NO_MODEL)).not.toBeInTheDocument();
    expect(screen.getByText('Help topics · read-only')).toBeInTheDocument();
  });

  it('a restored conversation does not keep the question box: help topics, no notice', async () => {
    window.sessionStorage.clear();
    const { saveTranscript } = await import('../src/components/ask/transcript-store');
    saveTranscript([{ role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer' }]);
    getAskAvailability.mockResolvedValue({ success: true, data: { available: false, reason: 'platform-model-disabled', message: NO_MODEL } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
    expect(screen.queryByText(NO_MODEL)).not.toBeInTheDocument();
  });
});

describe('the notices are announced, and the disabled box says why (ASK-PLAT-9)', () => {
  it('help topics: the notice is a status region', async () => {
    getAskAvailability.mockResolvedValue(askClosed());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    const text = await screen.findByText(ASK_OFF_MESSAGE);
    expect(text.closest('[role="status"]')).not.toBeNull();
  });

  it('closing mid-conversation: the notice is a status region, the box is described by it, and focus moves to it', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: true, closesAt: soon(600) } })
      .mockResolvedValue(askClosed());
    askAgentStream.mockImplementation(() => (async function* turn() {
      yield { type: 'token', data: 'An answer.' };
      yield { type: 'done' };
    })());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    const box = await screen.findByLabelText('Ask a question');
    fireEvent.change(box, { target: { value: 'How do I set up SSO?' } });
    fireEvent.click(screen.getByLabelText('Send'));
    expect(await screen.findByText('An answer.')).toBeInTheDocument();
    (screen.getByLabelText('Ask a question') as HTMLTextAreaElement).focus();
    const text = await screen.findByText(ASK_OFF_MESSAGE, {}, { timeout: 4000 });
    const notice = text.closest('[role="status"]') as HTMLElement;
    expect(notice).not.toBeNull();
    const described = screen.getByLabelText('Ask a question').getAttribute('aria-describedby');
    expect(described).toBe(notice.id);
    await waitFor(() => expect(document.activeElement).toBe(notice));
  });
});
