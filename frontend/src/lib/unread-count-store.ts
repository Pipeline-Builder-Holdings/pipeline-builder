// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The signed-in user's unread-message count, shared by every surface that shows
 * it (the sidebar badge, the messages page).
 *
 * One store instead of a count per component: when the messages page learns a
 * new count over SSE — or marks a message read — the sidebar badge shows it
 * immediately instead of lagging until its own next poll. And while a live
 * source (useMessages) is mounted, the sidebar stops polling altogether.
 */

import { useSyncExternalStore } from 'react';
import api from '@/lib/api/session-client';

let count = 0;
/** Bumped by every DIRECT publish (`setUnreadCount`: a mark-read, a session
 *  reset), so a server read that started before it can tell its answer is stale. */
let version = 0;
/** Server reads, numbered as they start; `appliedRead` is the newest one
 *  published, so an older read resolving after a newer one is dropped. */
let readSeq = 0;
let appliedRead = 0;
let liveSources = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Publish a new count (or derive it from the current one). */
export function setUnreadCount(next: number | ((prev: number) => number)): void {
  version += 1;
  publish(Math.max(0, typeof next === 'function' ? next(count) : next));
}

function publish(value: number): void {
  if (value === count) return;
  count = value;
  emit();
}

/** Read the count through the session client (the layout's poll). */
async function readUnreadCount(): Promise<number> {
  const result = await api.getUnreadCount();
  return result.data?.count || 0;
}

/**
 * Fetch the count from the server and publish it — unless a read that started
 * later has already landed, or a count was published directly while the
 * request was out (a mark-read, or the reset `clearSessionCaches` does at an
 * org switch / sign-out, after which a read still in flight is the previous
 * identity's count). Resolves to the
 * server's count, or null when the read failed. Failures are otherwise ignored —
 * the message service may not be running, and the badge is non-critical.
 *
 * @param read - how to read the count (default: the session client).
 */
export async function refreshUnreadCount(read: () => Promise<number> = readUnreadCount): Promise<number | null> {
  const startedAt = version;
  const seq = ++readSeq;
  try {
    const value = Math.max(0, await read());
    if (version === startedAt && seq > appliedRead) {
      appliedRead = seq;
      publish(value);
    }
    return value;
  } catch {
    /* keep the last known count */
    return null;
  }
}

/** The layout's poll: a no-op while a live source is keeping the count fresh
 *  (checked at call time, so a source that mounted in the same commit counts). */
export async function pollUnreadCount(): Promise<void> {
  if (liveSources === 0) await refreshUnreadCount();
}

/**
 * Declare a component that keeps the count current by itself (SSE, or its own
 * fallback polling). Returns the release function; call it on unmount.
 */
export function acquireLiveUnreadSource(): () => void {
  liveSources += 1;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    liveSources -= 1;
    emit();
  };
}

/** Current count, and whether a live source is keeping it fresh. */
export function useUnreadCount(): { unreadCount: number; hasLiveSource: boolean } {
  const unreadCount = useSyncExternalStore(subscribe, () => count, () => 0);
  const hasLiveSource = useSyncExternalStore(subscribe, () => liveSources > 0, () => false);
  return { unreadCount, hasLiveSource };
}

/** Test-only: reset the module state between tests. */
export function __resetUnreadCountStoreForTests(): void {
  count = 0;
  version = 0;
  readSeq = 0;
  appliedRead = 0;
  liveSources = 0;
  emit();
}
