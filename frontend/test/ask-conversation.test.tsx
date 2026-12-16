// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask transcript's bubbles:
 *
 *   - a settled answer renders the Markdown subset models answer in (fenced
 *     code with a copy button, inline code, bold, lists, safe links) as React
 *     nodes, while a streaming bubble stays plain text;
 *   - a model-written link that leaves the dashboard and the docs site is shown
 *     as its label only;
 *   - a settled answer can be copied, and a thumbs-down offers optional reasons;
 *   - a restored answer that had a draft says the draft was not kept.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AskConversation } from '../src/components/ask/AskConversation';
import type { ChatMessage } from '../src/components/ask/ask-chat';

function renderConversation(messages: ChatMessage[], overrides: Partial<Parameters<typeof AskConversation>[0]> = {}) {
  const props = {
    scrollRef: { current: null },
    messages,
    error: null,
    sendBlocked: false,
    isReadOnly: false,
    commitAllowed: () => true,
    onSend: jest.fn<AnyFn>(),
    onRate: jest.fn<AnyFn>(),
    onReason: jest.fn<AnyFn>(),
    onCommit: jest.fn<AnyFn>(),
    onDismiss: jest.fn<AnyFn>(),
    onClose: jest.fn<AnyFn>(),
    ...overrides,
  };
  const view = render(<AskConversation {...props} />);
  return { ...props, rerender: (next: ChatMessage[]) => view.rerender(<AskConversation {...props} messages={next} />) };
}

const MARKDOWN = [
  'Set these **two** variables:',
  '',
  '- `BILLING_ENABLED`',
  '- `BILLING_PROVIDER`',
  '',
  '```bash',
  'export BILLING_ENABLED=true',
  '```',
  '',
  'See [billing settings](/dashboard/billing), [the docs](docs/billing.md#setup) and [this](javascript:alert(1)) or [elsewhere](https://evil.example/x).',
].join('\n');

describe('AskConversation — answer rendering', () => {
  it('renders a settled answer\'s Markdown: code fence with copy, inline code, bold, list', () => {
    renderConversation([{ role: 'user', content: 'q' }, { role: 'assistant', content: MARKDOWN }]);
    expect(screen.getByRole('region', { name: 'bash code' })).toHaveTextContent('export BILLING_ENABLED=true');
    expect(screen.getByText('two').tagName).toBe('STRONG');
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['BILLING_ENABLED', 'BILLING_PROVIDER']);
    expect(within(items[0]!).getByText('BILLING_ENABLED').tagName).toBe('CODE');
    expect(screen.queryByText(/```/)).not.toBeInTheDocument();
  });

  it('keeps dashboard and docs links, and shows any other target as plain text', () => {
    renderConversation([{ role: 'assistant', content: MARKDOWN }]);
    expect(screen.getByRole('link', { name: 'billing settings' })).toHaveAttribute('href', '/dashboard/billing');
    expect(screen.getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://docs.pipeline-builder.io/docs/billing.html#setup');
    expect(screen.queryByRole('link', { name: 'this' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'elsewhere' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText(/or elsewhere\./)).toBeInTheDocument();
  });

  it('a streaming bubble stays plain text, so a half-open fence does not flicker', () => {
    renderConversation([{ role: 'assistant', content: 'Run:\n```bash\nexport A=', pending: true }]);
    expect(screen.queryByRole('region', { name: /code/ })).not.toBeInTheDocument();
    expect(screen.getByText(/```bash/)).toBeInTheDocument();
  });
});

describe('AskConversation — copy and feedback reasons', () => {
  it('offers a copy action on a settled answer only', () => {
    renderConversation([{ role: 'assistant', content: 'plain answer' }, { role: 'assistant', content: 'half', pending: true }]);
    expect(screen.getAllByRole('button', { name: 'Copy answer' })).toHaveLength(1);
  });

  it('after a thumbs-down, offers optional reasons and reports the chosen one', () => {
    const props = renderConversation([{ role: 'assistant', content: 'an answer', rated: 'down' }]);
    const reasons = screen.getByRole('group', { name: 'What was wrong?' });
    expect(within(reasons).getAllByRole('button').map((b) => b.textContent)).toEqual(['Wrong', 'Outdated', "Didn't answer"]);
    fireEvent.click(within(reasons).getByRole('button', { name: 'Outdated' }));
    expect(props.onReason).toHaveBeenCalledWith(0, 'outdated', []);
  });

  it('shows no reasons after a thumbs-up, or once a reason was given', () => {
    renderConversation([
      { role: 'assistant', content: 'a', rated: 'up' },
      { role: 'assistant', content: 'b', rated: 'down', ratedReason: 'wrong' },
    ]);
    expect(screen.queryByRole('group', { name: 'What was wrong?' })).not.toBeInTheDocument();
  });
});

describe('AskConversation — restored drafts', () => {
  it('says a restored answer\'s draft was not kept', () => {
    renderConversation([{ role: 'assistant', content: 'I drafted a pipeline for review.', hadProposal: true }]);
    expect(screen.getByText(/The draft from this answer isn.t kept after closing Ask/)).toBeInTheDocument();
  });
});

describe('AskConversation — draft cards', () => {
  it('keeps each card bound to ITS draft when an earlier sibling is dismissed (a card\'s DOM state never moves to another draft)', () => {
    const first = { kind: 'pipeline', target: 'first-draft', description: 'first' } as never;
    const second = { kind: 'pipeline', target: 'second-draft', description: 'second' } as never;
    const { rerender } = renderConversation([{ role: 'assistant', content: 'drafted two', proposals: [{ proposal: first }, { proposal: second }] }]);
    const secondCard = screen.getByText('second-draft').closest('div.rounded-xl');
    expect(secondCard).not.toBeNull();
    rerender([{ role: 'assistant', content: 'drafted two', proposals: [{ proposal: second }] }]);
    expect(screen.getByText('second-draft').closest('div.rounded-xl')).toBe(secondCard);
  });
});

describe('persistable', () => {
  it('keeps a boolean marker (never the draft) for an answer that had a proposal, and the feedback reason', async () => {
    const { persistable } = await import('../src/components/ask/ask-chat');
    const kept = persistable([
      { role: 'assistant', content: 'drafted', proposals: [{ proposal: { kind: 'pipeline' } as never, status: 'created' }], rated: 'down', ratedReason: 'wrong' },
      { role: 'assistant', content: 'plain' },
    ]);
    expect(kept[0]).toEqual({ role: 'assistant', content: 'drafted', sources: undefined, rated: 'down', ratedReason: 'wrong', hadProposal: true });
    expect(kept[1]).not.toHaveProperty('hadProposal');
    expect(persistable(kept)[0]).toHaveProperty('hadProposal', true);
  });
});
