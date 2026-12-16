// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { KeyboardEvent } from 'react';

/**
 * The keyboard an open `role="menu"` owes the user (MenuButton, the org
 * switcher): the arrow keys wrap through `items`, Home / End jump to either
 * end, Escape closes it (and stops there, so an enclosing dialog stays open)
 * and Tab dismisses it — tabbing out is a dismissal, not navigation within it.
 */
export function handleMenuKey(
  e: KeyboardEvent,
  items: HTMLElement[],
  { onEscape, onTab }: { onEscape: () => void; onTab: () => void },
): void {
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === 'Escape') {
    e.stopPropagation();
    onEscape();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (items.length === 0) return;
    const next = e.key === 'ArrowDown'
      ? (index < 0 ? 0 : (index + 1) % items.length)
      : (index <= 0 ? items.length - 1 : index - 1);
    items[next]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    (e.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
  } else if (e.key === 'Tab') {
    onTab();
  }
}
