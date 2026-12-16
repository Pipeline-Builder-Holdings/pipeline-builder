// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { COPY_FEEDBACK_RESET_MS } from '@/lib/constants';
import { COPY_STATE_VIEW } from './copy-state';

interface Props {
  /** The full value to copy. */
  value: string;
  /** Optional shorter display string — defaults to `value`. Useful for
   *  showing a truncated ObjectId like `…a1b2c3` while still copying the
   *  full thing. */
  display?: string;
  /** Visual size, matching the rest of the primitive UI library. */
  size?: 'sm' | 'md' | 'lg';
  /** The copy button's accessible name — say WHAT it copies where several sit
   *  together (default "Copy to clipboard"). */
  label?: string;
}

const CODE_CLASS: Record<NonNullable<Props['size']>, string> = {
  sm: 'text-xs',
  md: 'text-sm',
  lg: 'text-base',
};

/**
 * Inline `<code>id</code>` + tiny copy icon. Built for tables / dl rows
 * where the full ObjectId is the truth but a giant copy button would
 * dominate the cell. The bigger `CopyButton` from this directory is
 * still the right choice for one-off "copy command" boxes.
 */
export function CopyableId({ value, display, size = 'md', label = 'Copy to clipboard' }: Props) {
  const { state, copy } = useCopyToClipboard(COPY_FEEDBACK_RESET_MS);
  const { Icon, iconClass, title } = COPY_STATE_VIEW[state];

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    void copy(value);
  };

  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      <code className={`${CODE_CLASS[size]} text-fg-muted break-all`}>
        {display ?? value}
      </code>
      <button
        type="button"
        onClick={handleClick}
        title={title}
        aria-label={label}
        className="inline-flex h-5 w-5 items-center justify-center rounded text-fg-subtle hover:bg-surface-muted hover:text-fg"
      >
        <Icon className={`h-3.5 w-3.5 ${iconClass}`.trimEnd()} />
      </button>
    </span>
  );
}
