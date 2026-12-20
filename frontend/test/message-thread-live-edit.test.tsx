// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An open thread re-reads when the live stream says a message in it was
 * edited elsewhere (MESSAGE_EDITED, surfaced by useMessages as `lastEdit`),
 * so the new text shows without reopening the thread. An edit of another
 * thread does not re-read this one.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThreadView } from '../src/components/message/ThreadView';
import type { Message } from '../src/types';

const getThread = jest.fn<AnyFn>();
const replyToMessage = jest.fn<AnyFn>();
const uploadAttachment = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getThread: (...a: unknown[]) => getThread(...a),
    replyToMessage: (...a: unknown[]) => replyToMessage(...a),
    uploadAttachment: (...a: unknown[]) => uploadAttachment(...a),
  },
}));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ organizations: [{ id: 'org-1', name: 'Acme' }] })));

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

const ROOT = {
  id: 'm1', subject: 'Maintenance', content: 'down at 9',
  orgId: 'org-2', recipientOrgId: 'org-1', createdBy: 'u2', messageType: 'direct',
  priority: 'normal', createdAt: '2026-09-01T00:00:00Z', isRead: true, attachments: [],
} as unknown as Message;

function thread(lastEdit: React.ComponentProps<typeof ThreadView>['lastEdit']) {
  return (
    <ThreadView
      rootMessage={ROOT}
      currentOrgId="org-1"
      currentUserId="u1"
      onBack={jest.fn<AnyFn>()}
      onThreadRead={jest.fn<AnyFn>()}
      canWrite
      lastEdit={lastEdit}
    />
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  getThread.mockResolvedValue({ data: { messages: [ROOT] } });
});

describe('ThreadView — live edits', () => {
  it('re-reads and shows the edited text when a message in THIS thread was edited', async () => {
    const { rerender } = render(thread(null));
    expect(await screen.findByText('down at 9')).toBeInTheDocument();
    expect(getThread).toHaveBeenCalledTimes(1);

    getThread.mockResolvedValue({ data: { messages: [{ ...ROOT, content: 'down at 10' }] } });
    rerender(thread({ messageId: 'm1', threadId: 'm1', seq: 1 }));
    expect(await screen.findByText('down at 10')).toBeInTheDocument();
    expect(getThread).toHaveBeenCalledTimes(2);
  });

  it('ignores an edit in another thread', async () => {
    const { rerender } = render(thread(null));
    await screen.findByText('down at 9');
    rerender(thread({ messageId: 'x1', threadId: 'x1', seq: 1 }));
    await waitFor(() => expect(getThread).toHaveBeenCalledTimes(1));
    expect(screen.getByText('down at 9')).toBeInTheDocument();
  });
});

describe('ThreadView — live replies', () => {
  it("shows the other party's reply when the stream reports one in THIS thread", async () => {
    const { rerender } = render(thread(null));
    await screen.findByText('down at 9');

    const reply = { ...ROOT, id: 'r2', threadId: 'm1', content: 'thanks, noted', createdAt: '2026-09-01T01:00:00Z' };
    getThread.mockResolvedValue({ data: { messages: [ROOT, reply] } });
    rerender(thread({ messageId: 'r2', threadId: 'm1', seq: 1 }));
    expect(await screen.findByText('thanks, noted')).toBeInTheDocument();
    expect(screen.getAllByText('down at 9')).toHaveLength(1);
  });

  it('a live re-read that already holds my sending reply does not leave it twice once the send lands', async () => {
    let land!: (v: unknown) => void;
    replyToMessage.mockReturnValue(new Promise((r) => { land = r; }));
    const { rerender } = render(thread(null));
    await screen.findByText('down at 9');

    fireEvent.change(screen.getByRole('textbox', { name: 'Reply to conversation' }), { target: { value: 'on it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('on it')).toBeInTheDocument();

    // Another frame for this thread arrives while the send is out, and the
    // re-read already contains my reply under its server id.
    const mine = { ...ROOT, id: 'r5', threadId: 'm1', orgId: 'org-1', content: 'on it', createdAt: '2026-09-01T02:00:00Z' };
    getThread.mockResolvedValue({ data: { messages: [ROOT, mine] } });
    rerender(thread({ messageId: 'r9', threadId: 'm1', seq: 1 }));
    await waitFor(() => expect(getThread).toHaveBeenCalledTimes(2));

    await act(async () => { land({ data: mine }); });
    await waitFor(() => expect(screen.getAllByText('on it')).toHaveLength(1));
  });

  it('a reply sent while the thread is still loading survives the load landing (and its failure stays retryable)', async () => {
    let loaded!: (v: unknown) => void;
    getThread.mockReturnValue(new Promise((r) => { loaded = r; }));
    replyToMessage.mockRejectedValue(new Error('network'));
    render(thread(null));

    fireEvent.change(screen.getByRole('textbox', { name: 'Reply to conversation' }), { target: { value: 'quick one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await act(async () => { loaded({ data: { messages: [ROOT] } }); });

    expect(await screen.findByText('down at 9')).toBeInTheDocument();
    expect(screen.getByText('quick one')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Dismiss failed reply' })).toBeInTheDocument();
  });

  it('a reply confirmed before the (older) thread read lands is not wiped by it', async () => {
    let loaded!: (v: unknown) => void;
    getThread.mockReturnValue(new Promise((r) => { loaded = r; }));
    replyToMessage.mockResolvedValue({ data: { ...ROOT, id: 'r7', threadId: 'm1', orgId: 'org-1', content: 'fast reply' } });
    render(thread(null));

    fireEvent.change(screen.getByRole('textbox', { name: 'Reply to conversation' }), { target: { value: 'fast reply' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(replyToMessage).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    await act(async () => { loaded({ data: { messages: [ROOT] } }); });

    expect(await screen.findByText('down at 9')).toBeInTheDocument();
    expect(screen.getAllByText('fast reply')).toHaveLength(1);
  });
});

describe('ThreadView — failures and half-typed replies', () => {
  it('says the rest of the conversation is missing when the read fails, and can retry', async () => {
    getThread.mockRejectedValueOnce(new Error('down'));
    getThread.mockResolvedValue({ data: { messages: [ROOT, { ...ROOT, id: 'm2', content: 'all clear' }] } });
    render(thread(null));
    expect(await screen.findByText('down at 9')).toBeInTheDocument();
    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('all clear')).toBeInTheDocument();
    expect(screen.getAllByText('down at 9')).toHaveLength(1);
    expect(screen.queryByText(/could not be loaded/i)).not.toBeInTheDocument();
  });

  it('does not send on the Enter that confirms an IME candidate', async () => {
    render(thread(null));
    await screen.findByText('down at 9');
    const box = screen.getByLabelText('Reply to conversation');
    fireEvent.change(box, { target: { value: 'こんに' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(replyToMessage).not.toHaveBeenCalled();
    expect(box).toHaveValue('こんに');
  });

  it('dismissing a failed reply puts back its files as well as its text', async () => {
    uploadAttachment.mockResolvedValue({ data: { attachment: { id: 'a1', filename: 'log.txt', mimeType: 'text/plain', sizeBytes: 3 } } });
    replyToMessage.mockRejectedValue(new Error('down'));
    render(thread(null));
    await screen.findByText('down at 9');
    fireEvent.change(screen.getByLabelText('Attach files to reply'), { target: { files: [new File(['abc'], 'log.txt', { type: 'text/plain' })] } });
    await screen.findByText('log.txt');
    fireEvent.change(screen.getByLabelText('Reply to conversation'), { target: { value: 'see the log' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss failed reply' }));
    expect(screen.getByLabelText('Reply to conversation')).toHaveValue('see the log');
    expect(screen.getByText('log.txt')).toBeInTheDocument();
  });
});
