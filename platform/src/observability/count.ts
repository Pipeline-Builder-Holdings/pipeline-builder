// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { incCounter } from './metrics.js';

/**
 * Count something, never at the cost of the thing being counted. `incCounter`
 * throws when no metrics registry is wired (an operator script, a test, a
 * context that never booted metrics), and a counter on a request or delivery
 * path must not turn its answer into a 500 or strand a pass.
 */
export function countBestEffort(name: string, labels: Record<string, string> = {}): void {
  try {
    incCounter(name, labels);
  } catch {
    // No registry — nothing to count into.
  }
}
