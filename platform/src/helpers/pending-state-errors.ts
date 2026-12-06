// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Thrown by a pending-state store's `put` in production when the shared Redis
 * store can't take the write (helpers/pending-state-store.ts). Dependency-free
 * so `controller-helper.ts` can answer it 503 without loading the store.
 */
export const PENDING_STATE_UNAVAILABLE = 'PENDING_STATE_UNAVAILABLE';

/**
 * Thrown by `put` on a store created with `whenFull: 'refuse'` when its
 * in-memory fallback is at `maxEntries` with every entry still live. Those
 * stores hold state someone is in the middle of (a passkey ceremony), so
 * evicting the oldest would break a live sign-in to make room for a new one;
 * the new request is refused instead (the caller answers 503).
 */
export const PENDING_STATE_FULL = 'PENDING_STATE_FULL';
