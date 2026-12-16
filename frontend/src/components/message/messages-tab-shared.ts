// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { MessageView } from '@/hooks/useMessages';

/**
 * Inbox tab. Each value is a distinct SERVER endpoint (`/messages`,
 * `/messages/conversations`, `/messages/announcements`) with its own pagination
 * — not a client-side filter over the pages already loaded, so both the list
 * and its count describe everything the server holds.
 */
export type MessageFilter = MessageView;

/**
 * Per-tab presentation, in tab order: the tab `label`, the plural `noun` for
 * the heading and empty states, the `messageType` a bulk "remove all matching"
 * narrows to, and the `emptyDescription` shown when the tab has nothing at all.
 */
export const MESSAGE_FILTERS = {
  all: { label: 'All', noun: 'messages', messageType: undefined, emptyDescription: undefined },
  conversations: {
    label: 'Conversations', noun: 'conversations', messageType: 'conversation',
    emptyDescription: 'No conversations yet — start one with the + button.',
  },
  announcements: {
    label: 'Announcements', noun: 'announcements', messageType: 'announcement',
    emptyDescription: 'No announcements have been sent to your organization.',
  },
} as const satisfies Record<MessageFilter, {
  label: string;
  noun: string;
  messageType: 'conversation' | 'announcement' | undefined;
  emptyDescription: string | undefined;
}>;

/** The tab keys, in display order. */
export const MESSAGE_FILTER_KEYS = Object.keys(MESSAGE_FILTERS) as MessageFilter[];

/**
 * What a confirmed remove-from-inbox acts on: the ticked rows, or EVERY
 * message the active tab + filters + search match on the server.
 */
export type RemoveScope = { kind: 'ids'; ids: string[] } | { kind: 'matching'; count: number };

/** Most ids one bulk call takes (mirrors api-core's `MESSAGE_BULK_MAX_IDS`); larger selections are chunked. */
const MESSAGE_BULK_MAX_IDS = 200;

/** Split `ids` into bulk-route-sized chunks. */
export function chunks(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += MESSAGE_BULK_MAX_IDS) out.push(ids.slice(i, i + MESSAGE_BULK_MAX_IDS));
  return out;
}

/** Query-string key of the message deep link: `/dashboard/inbox?tab=messages&message=<id>`. */
export const MESSAGE_QUERY_KEY = 'message';
