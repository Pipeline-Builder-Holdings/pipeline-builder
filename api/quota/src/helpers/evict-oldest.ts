// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { tunables } from '../config/tunables.js';

/**
 * Make room for one more entry in a per-pod memo: at `tunables.cacheMaxEntries`
 * the oldest write is dropped (Map and Set keep insertion order), so a huge
 * fleet cannot grow the memo without limit on a long-lived pod.
 */
export function evictOldestAtCap<K>(memo: { size: number; keys(): Iterator<K>; delete(key: K): boolean }): void {
  if (memo.size < tunables.cacheMaxEntries) return;
  const oldest = memo.keys().next();
  if (!oldest.done) memo.delete(oldest.value);
}
