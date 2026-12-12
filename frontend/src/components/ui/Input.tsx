// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { InputHTMLAttributes, Ref } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** `lg` applies the `.input-lg` sizing. */
  inputSize?: 'md' | 'lg';
  /** React 19 passes `ref` as a regular prop; it's spread onto the native
   *  `<input>` so callers can grab the DOM node (focus, indeterminate, …). */
  ref?: Ref<HTMLInputElement>;
}

/**
 * Typed wrapper over the `.input` CSS layer. Merges any extra `className` last,
 * so it composes with `FormField` (which injects `input-error`/`input-success`
 * and the `id`/`aria-*` wiring by cloning its child).
 *
 * `readOnly` adds `input-readonly`, drawn as a muted, non-editable value, so a
 * fixed field (the Organization in the create dialogs, an org slug) doesn't
 * look like a box you can type in. It stays focusable and selectable, so the
 * value can still be copied, unlike `disabled`.
 */
export function Input({ inputSize = 'md', className = '', ...props }: InputProps) {
  const classes = ['input', inputSize === 'lg' && 'input-lg', props.readOnly && 'input-readonly', className].filter(Boolean).join(' ');
  return <input className={classes} {...props} />;
}
