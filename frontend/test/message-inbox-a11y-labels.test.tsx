// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What the inbox's small controls say to assistive tech, and what they say
 * they do.
 *
 * - The type tabs (All / Conversations / Announcements) showed the active one
 *   by colour alone.
 * - The unread badge read as a bare number ("3").
 * - Every row's trash button was "Delete message" — a screen-reader list of N
 *   identical buttons with no way to tell which row each deletes.
 * - The deep-link error's button said "Retry" but only dismissed the error.
 * - A failed attachment download said so only by colour and a tooltip.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { InboxFilterBar } from '../src/components/message/InboxFilterBar';
import { MessageBadge } from '../src/components/message/MessageBadge';
import { MessageList } from '../src/components/message/MessageList';
import { MessageAttachments } from '../src/components/message/MessageAttachments';
import type { InboxQuery } from '../src/hooks/useInboxQuery';
import type { Message, MessageAttachment } from '../src/types';

const fetchAttachmentBlob = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { fetchAttachmentBlob: (...a: unknown[]) => fetchAttachmentBlob(...a) },
}));

const QUERY = { tab: 'conversations', q: '', removed: false, read: '', priority: '', channel: '', from: '', org: '' } as unknown as InboxQuery;

function renderFilterBar(over: Partial<React.ComponentProps<typeof InboxFilterBar>> = {}) {
  return render(
    <InboxFilterBar
      inboxQuery={QUERY}
      setQuery={jest.fn<AnyFn>()}
      searchInput=""
      setSearchInput={jest.fn<AnyFn>()}
      deepLinkError={null}
      onDismissDeepLinkError={jest.fn<AnyFn>()}
      messageFilter="conversations"
      removedView={false}
      filtersActive={false}
      teammateOptions={[]}
      counterpartyOptions={[]}
      onSenderFocus={jest.fn<AnyFn>()}
      total={0}
      isReadOnly={false}
      selectedCount={0}
      onRemoveAllMatching={jest.fn<AnyFn>()}
      {...over}
    />,
  );
}

describe('inbox type tabs', () => {
  it('say which one is selected', () => {
    renderFilterBar();
    expect(screen.getByRole('button', { name: 'Conversations' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('the deep-link error', () => {
  it('labels its button for what it does — dismiss, not retry', () => {
    const onDismiss = jest.fn<AnyFn>();
    renderFilterBar({ deepLinkError: 'That message could not be found', onDismissDeepLinkError: onDismiss });
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalled();
  });
});

describe('the unread badge', () => {
  it('is announced as an unread count, not a bare number', () => {
    render(<MessageBadge count={3} />);
    expect(screen.getByLabelText('3 unread messages')).toBeInTheDocument();
  });
});

describe('row delete buttons', () => {
  it('name the message each one deletes', () => {
    const msg = (id: string, subject: string) => ({
      id, subject, content: 'x', orgId: 'org-1', recipientOrgId: 'org-2', messageType: 'conversation',
      createdAt: '2026-01-01T00:00:00Z', readBy: {},
    }) as unknown as Message;
    render(
      <MessageList
        messages={[msg('a', 'Build broke'), msg('b', 'Quota raised')]}
        onSelect={jest.fn<AnyFn>()}
        currentOrgId="org-1"
        onDelete={jest.fn<AnyFn>()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Delete message: Build broke' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete message: Quota raised' })).toBeInTheDocument();
  });
});

describe('a failed attachment download', () => {
  it('says so in the button name, not only in colour and a tooltip', async () => {
    fetchAttachmentBlob.mockRejectedValue(new Error('boom'));
    const att = { id: 'a1', filename: 'build.log', contentType: 'text/plain', sizeBytes: 3 } as MessageAttachment;
    render(<MessageAttachments messageId="m1" attachments={[att]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download build.log' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /download of build\.log failed/i })).toBeInTheDocument());
  });
});
