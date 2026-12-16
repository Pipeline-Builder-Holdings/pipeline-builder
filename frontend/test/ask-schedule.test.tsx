// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's own schedule (`ASK_AGENT_SCHEDULE_*`), apart from the Platform model's:
 *
 *  - Outside Ask's window (`ask-scheduled-off`) the drawer opens on help topics
 *    with the window's message, and offers NO "Use an AI provider": no provider
 *    or key opens the question box.
 *  - While the drawer is open it re-reads availability at the next window edge
 *    (`closesAt` while open, `resumesAt` while closed). When Ask closes mid
 *    session Send is blocked, and a turn already streaming finishes.
 *  - A turn refused with 503 `ASK_SCHEDULED_OFF` says so (no "try again", no
 *    "choose a provider") and re-reads availability, so the drawer follows.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BookOpen } from 'lucide-react';
import { platformAvailable } from './helpers/aiProviderFixtures';
import { ApiError } from '../src/lib/api/errors';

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
  data: { available: false, reason: 'ask-scheduled-off', message: ASK_OFF_MESSAGE, resumesAt, requiresProvider: false },
});
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  getAskProviders.mockResolvedValue(platformAvailable());
  getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: { anthropic: { configured: true } }, aiEnabled: true } });
});

describe('Ask outside its own window', () => {
  it('opens on help topics with the message, and offers no "Use an AI provider" — even with an org key saved', async () => {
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
    await waitFor(() => expect(screen.getByLabelText('Provider')).not.toHaveValue(''));
    const box = screen.getByLabelText('Ask a question');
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

  it('naming a reason no provider gets around ends "Use an AI provider": help topics again', async () => {
    getAskAvailability
      .mockResolvedValueOnce({ success: true, data: { available: false, reason: 'scheduled-off', requiresProvider: true, message: 'The platform model is off right now.', resumesAt: soon(300) } })
      .mockResolvedValue({ success: true, data: { available: false, reason: 'disabled-by-deployment', requiresProvider: false, message: 'Ask is turned off on this platform.' } });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    fireEvent.click(await screen.findByRole('button', { name: /use an ai provider/i }));
    expect(await screen.findByLabelText('Ask a question')).toBeInTheDocument();
    expect(await screen.findByText('Ask is turned off on this platform.', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(await screen.findByPlaceholderText('Search help topics…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ask a question')).not.toBeInTheDocument();
  });
});

describe('a turn refused with ASK_SCHEDULED_OFF', () => {
  it('says why without "try again" or "choose a provider", and re-reads availability', async () => {
    getAskAvailability.mockResolvedValueOnce({ success: true, data: { available: true } }).mockResolvedValue(askClosed());
    askAgentStream.mockImplementation(() => (async function* refused() {
      yield { type: 'error', code: 'ASK_SCHEDULED_OFF', status: 503, message: ASK_OFF_MESSAGE, details: { resumesAt: '2099-01-07T13:00:00.000Z' } };
    })());
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await waitFor(() => expect(screen.getByLabelText('Provider')).not.toHaveValue(''));
    fireEvent.change(screen.getByLabelText('Ask a question'), { target: { value: 'hello' } });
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
