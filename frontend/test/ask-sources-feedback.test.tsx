// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The three things that connect the assistant to the docs it answers from:
 *
 *   1. CITATIONS ARE REACHABLE. They rendered as plain text while the server had
 *      always sent a `url`, so the claim "grounded in the docs" was unverifiable
 *      by the reader. An in-app topic is preferred over the public site, through
 *      the generated `doc-map` — the key `sourceDoc` was put there for and which
 *      nothing had ever read.
 *   2. THE TRANSCRIPT SURVIVES A CLOSE. The panel unmounts on close, so the
 *      conversation used to die with it.
 *   3. FEEDBACK IS RECORDED, with the cited docs and WITHOUT the question. The
 *      doc is the thing that gets fixed; the question is the reader's own words
 *      and this service records safe metadata only.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BookOpen } from 'lucide-react';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ askAgentEnabled: true, isLoaded: true, isEnabled: () => true }),
}));

const askAgentStream = jest.fn<AnyFn>();
const sendAskFeedback = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAskAvailability: async () => ({ success: true, data: { available: true } }),
    getAskProviders: async () => require('./helpers/aiProviderFixtures').platformAvailable(),
    getOrgAIConfig: async () => ({ success: true, data: {} }),
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
    sendAskFeedback: (...a: unknown[]) => sendAskFeedback(...a),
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

import { AskPanel } from '../src/components/ask/AskPanel';
import { loadTranscript, saveTranscript, clearTranscript, resetTranscriptSession } from '../src/components/ask/transcript-store';
import { at } from './helpers/at';

/**
 * One finished turn citing three docs, as the server sends them: one entry per
 * retrieved CHUNK (`id` = chunk id, `doc` = the file), so a doc can appear more
 * than once. One has an in-app topic, one does not, and one is a folder README
 * (served by the docs site at the folder URL).
 */
async function* answerWithSources() {
  yield {
    type: 'sources',
    data: [
      { id: 'authentication.md#setting-up-sso', doc: 'authentication.md', title: 'Setting up SSO', url: 'docs/authentication#setting-up-sso' },
      { id: 'authentication.md#passwords', doc: 'authentication.md', title: 'Passwords', url: 'docs/authentication#passwords' },
      { id: 'plugins/security.md#scanners', doc: 'plugins/security.md', title: 'Security plugins', url: 'docs/plugins/security#scanners' },
      { id: 'plugins/README.md#catalog', doc: 'plugins/README.md', title: 'Plugin catalog', url: 'docs/plugins/#catalog' },
    ],
  };
  yield { type: 'token', data: 'Use SSO.' };
}

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  sendAskFeedback.mockResolvedValue({ success: true, data: { recorded: true } });
  askAgentStream.mockImplementation(() => answerWithSources());
});

async function ask() {
  await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
  const box = await screen.findByLabelText('Ask a question');
  fireEvent.change(box, { target: { value: 'how do I set up SSO?' } });
  fireEvent.submit(box.closest('form')!);
  await screen.findAllByText(/Use SSO\./); // also in the sr-only live region
}


/** Render the panel and wait for its AI choice to settle: Send stays disabled until it does. */
async function renderReady(ui: Parameters<typeof render>[0]) {
  const view = render(ui);
  await waitFor(() => expect(screen.getByLabelText('Provider')).not.toHaveValue(''));
  return view;
}

describe('Ask citations', () => {
  it('links a cited doc to the in-app topic generated from it, at the cited section', async () => {
    await ask();
    const link = await screen.findByRole('link', { name: /Authentication & SSO/ });
    // The help page's topic anchor plus the top-ranked chunk's section — not the docs site.
    expect(link).toHaveAttribute('href', '/dashboard/help#topic-authentication/setting-up-sso');
  });

  it('shows one row per doc, however many of its chunks were cited', async () => {
    await ask();
    await screen.findByRole('link', { name: /Authentication & SSO/ });
    expect(screen.getAllByRole('link', { name: /Authentication & SSO/ })).toHaveLength(1);
    expect(screen.queryByText('Passwords')).not.toBeInTheDocument();
  });

  it('falls back to the published docs site for a doc with no topic, keeping the anchor', async () => {
    await ask();
    const link = await screen.findByRole('link', { name: /Security plugins/ });
    // Jekyll serves these at `<path>.html`; the server's url carries no extension.
    expect(link).toHaveAttribute('href', 'https://docs.pipeline-builder.io/docs/plugins/security.html#scanners');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('links a folder README to the folder URL, with no .html', async () => {
    await ask();
    const link = await screen.findByRole('link', { name: /Plugin catalog/ });
    expect(link).toHaveAttribute('href', 'https://docs.pipeline-builder.io/docs/plugins/#catalog');
  });
});

describe('Ask feedback', () => {
  it('records the rating with the docs the answer cited', async () => {
    await ask();
    fireEvent.click(await screen.findByLabelText('This answer was not helpful'));

    await waitFor(() => expect(sendAskFeedback).toHaveBeenCalled());
    const body = at(sendAskFeedback.mock.calls, 0)[0] as Record<string, unknown>;
    expect(body).toEqual({
      kind: 'answer',
      rating: 'down',
      // The actionable half: which docs produced the bad answer — one per doc.
      sources: ['authentication.md', 'plugins/security.md', 'plugins/README.md'],
    });
  });

  it('sends an optional reason after a thumbs-down as its own record, and then settles', async () => {
    await ask();
    fireEvent.click(await screen.findByLabelText('This answer was not helpful'));
    fireEvent.click(await screen.findByRole('button', { name: "Didn't answer" }));
    await waitFor(() => expect(sendAskFeedback).toHaveBeenCalledTimes(2));
    expect(at(sendAskFeedback.mock.calls, 1)[0]).toEqual({
      kind: 'answer-reason',
      reason: 'unanswered',
      sources: ['authentication.md', 'plugins/security.md', 'plugins/README.md'],
    });
    expect(screen.queryByRole('group', { name: 'What was wrong?' })).not.toBeInTheDocument();
  });

  it('never sends the question', async () => {
    await ask();
    fireEvent.click(await screen.findByLabelText('This answer was helpful'));
    await waitFor(() => expect(sendAskFeedback).toHaveBeenCalled());
    expect(JSON.stringify(at(sendAskFeedback.mock.calls, 0)[0])).not.toContain('SSO?');
  });

  it('settles after a vote instead of inviting another', async () => {
    await ask();
    fireEvent.click(await screen.findByLabelText('This answer was helpful'));
    expect(await screen.findByText(/Thanks — noted\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('This answer was helpful')).not.toBeInTheDocument();
  });
});

describe('Ask transcript', () => {
  it('survives the panel closing', async () => {
    const { unmount } = await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    const box = await screen.findByLabelText('Ask a question');
    fireEvent.change(box, { target: { value: 'how do I set up SSO?' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findAllByText(/Use SSO\./);
    await waitFor(() => expect(loadTranscript().length).toBeGreaterThan(0));

    unmount(); // what closing the drawer does
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    expect((await screen.findAllByText(/Use SSO\./)).length).toBeGreaterThan(0);
  });

  it('is dropped by Clear', async () => {
    await ask();
    fireEvent.click(await screen.findByRole('button', { name: /clear/i }));
    await waitFor(() => expect(screen.queryAllByText(/Use SSO\./)).toHaveLength(0));
    expect(loadTranscript()).toEqual([]);
  });

  it('is dropped at a session boundary, and a panel still open never writes it back', async () => {
    const { unmount } = await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    const box = await screen.findByLabelText('Ask a question');
    fireEvent.change(box, { target: { value: 'how do I set up SSO?' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findAllByText(/Use SSO\./);
    await waitFor(() => expect(loadTranscript().length).toBeGreaterThan(0));

    // Logout / org switch (clearSessionCaches).
    resetTranscriptSession();
    expect(loadTranscript()).toEqual([]);

    // The old panel settling again must not resurrect the previous conversation.
    const before = screen.getAllByText(/Use SSO\./).length;
    fireEvent.change(screen.getByLabelText('Ask a question'), { target: { value: 'again' } });
    fireEvent.submit(screen.getByLabelText('Ask a question').closest('form')!);
    await waitFor(() => expect(screen.getAllByText(/Use SSO\./).length).toBeGreaterThan(before));
    expect(loadTranscript()).toEqual([]);

    unmount();
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Ask a question');
    expect(screen.queryAllByText(/Use SSO\./)).toHaveLength(0);
  });
});

describe('what the transcript keeps', () => {
  it('never persists a drafted proposal', async () => {
    // A proposal holds RAW field values; redaction happens where it renders, and
    // that allowlist is documented as "admits no secret today … defence in
    // depth". Persisting the object would make that assumption load-bearing for
    // storage instead of for a view, which is a far worse place for it. The
    // draft is also live session state the commit path re-reads anyway.
    askAgentStream.mockImplementation(async function* () {
      yield { type: 'token', data: 'Here is a draft.' };
      yield {
        type: 'proposal',
        data: {
          kind: 'plugin',
          config: { name: 'acme', version: '1.0.0', apiToken: 'super-secret-value' },
        },
      };
    });
    await renderReady(<AskPanel onClose={jest.fn<AnyFn>()} />);
    const box = await screen.findByLabelText('Ask a question');
    fireEvent.change(box, { target: { value: 'draft me a plugin' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findAllByText(/Here is a draft\./);

    await waitFor(() => expect(loadTranscript().length).toBeGreaterThan(0));
    const stored = JSON.stringify(loadTranscript());
    expect(stored).toContain('Here is a draft.');
    expect(stored).not.toContain('super-secret-value');
    expect(stored).not.toContain('proposal');
  });
});

describe('transcript store', () => {
  it('survives storage being unavailable', async () => {
    // Private windows and blocked site data make the ACCESSOR throw, not return
    // null. A panel that cannot persist must still open.
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage')!;
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() { throw new Error('SecurityError'); },
    });
    try {
      expect(() => saveTranscript([{ role: 'user', content: 'hi' }])).not.toThrow();
      expect(loadTranscript()).toEqual([]);
      expect(() => clearTranscript()).not.toThrow();
    } finally {
      Object.defineProperty(window, 'sessionStorage', original);
    }
  });

  it('drops the oldest turns rather than failing on an oversized transcript', async () => {
    const fat = { role: 'assistant', content: 'x'.repeat(200 * 1024) };
    saveTranscript([fat, fat, { role: 'user', content: 'keep me' }]);
    const back = loadTranscript<{ role: string; content: string }>();
    // The recent end is what is worth keeping.
    expect(at(back, -1).content).toBe('keep me');
  });
});
