// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

/** Asks before a regeneration replaces an AI draft the person edited. `children` says what is lost. */
export function ReplaceDraftDialog({ children, onConfirm, onCancel }: {
  children: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      title="Replace your edited draft?"
      confirmLabel="Regenerate"
      cancelLabel="Keep my draft"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className="text-sm text-fg-muted">{children}</p>
    </ConfirmDialog>
  );
}
