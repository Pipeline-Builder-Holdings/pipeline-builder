// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { KeyboardEvent } from 'react';

/**
 * Whether a key press in a message box means "send": Enter without Shift, and
 * not the Enter that only confirms an IME candidate (Japanese, Chinese, Korean
 * input) — that one would send a half-typed message. 229 is what Safari
 * reports for it, after `isComposing` has already cleared.
 */
export function isSendKey(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229;
}
