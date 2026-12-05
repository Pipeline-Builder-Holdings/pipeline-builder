// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { MessageFilter } from '@pipeline-builder/pipeline-data';

/**
 * Optional narrowing for the announcements / conversations tab views — the same
 * filters the mixed `/` inbox honors (see `MessageFilterSchema`), so a tab can
 * be filtered SERVER-side over the whole corpus rather than client-side over
 * whichever page happened to be loaded.
 */
export interface InboxFilters {
  /** Free-text term over subject/content. */
  search?: string;
  /** Read state for the REQUESTING org (`readBy` has its key or not). */
  isRead?: boolean;
  priority?: MessageFilter['priority'];
  channel?: string;
  /** Sender relative to the viewer — see `MessageFilter.sentBy`. */
  sentBy?: MessageFilter['sentBy'];
  /** A specific author (`created_by`). */
  senderUserId?: string;
  /** A specific counterparty org (sent by it, or addressed to it). */
  counterpartyOrgId?: string;
  /** List what this org REMOVED from its inbox instead of the inbox. */
  hidden?: boolean;
}

/**
 * Pick the inbox filters out of a validated query (or any wider object), as
 * a subset of the builder's `MessageFilter` — absent / empty keys stay absent. The ONE
 * place the inbox filter set is enumerated: the `/` list, the tab views and the
 * bulk hide all narrow through it, so a new filter cannot reach one and not the others.
 */
export function inboxFilterFields(f: InboxFilters): InboxFilters {
  return {
    ...(f.search ? { search: f.search } : {}),
    ...(f.isRead !== undefined ? { isRead: f.isRead } : {}),
    ...(f.priority ? { priority: f.priority } : {}),
    ...(f.channel ? { channel: f.channel } : {}),
    ...(f.sentBy ? { sentBy: f.sentBy } : {}),
    ...(f.senderUserId ? { senderUserId: f.senderUserId } : {}),
    ...(f.counterpartyOrgId ? { counterpartyOrgId: f.counterpartyOrgId } : {}),
    ...(f.hidden ? { hidden: true } : {}),
  };
}
