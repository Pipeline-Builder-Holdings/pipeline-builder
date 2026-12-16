// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';

/**
 * Run `reset` in the render where `key` changes (not in an effect), so nothing
 * keyed to the previous value is ever shown under the new one. The usual key is
 * the active org: a settings page stays mounted across an org switch, so the new
 * `orgId` arrives in place and the previous org's drafts, results and open
 * confirmations must go at once.
 *
 * `reset` may only set this component's own state (React re-renders before
 * committing). Returns true in the render where the key changed.
 */
export function useResetOnChange<K>(key: K, reset: () => void): boolean {
  const [seen, setSeen] = useState(key);
  if (seen === key) return false;
  setSeen(key);
  reset();
  return true;
}
