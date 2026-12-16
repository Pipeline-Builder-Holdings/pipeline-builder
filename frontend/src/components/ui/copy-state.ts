// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Check, Copy, X, type LucideIcon } from 'lucide-react';
import type { CopyState } from '@/hooks/useCopyToClipboard';

/** How each copy-feedback state looks, for CopyButton and CopyableId. */
export const COPY_STATE_VIEW = {
  idle: { Icon: Copy, iconClass: '', label: 'Copy', title: 'Copy to clipboard' },
  copied: { Icon: Check, iconClass: 'text-success', label: 'Copied', title: 'Copied!' },
  failed: { Icon: X, iconClass: 'text-danger', label: 'Failed', title: 'Copy failed' },
} as const satisfies Record<CopyState, { Icon: LucideIcon; iconClass: string; label: string; title: string }>;
