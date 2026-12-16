// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Row selection and the batch activate / deactivate / delete of the "My plugins" list. */

import { useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import { useRowSelection } from '@/components/dashboard/BulkActionBar';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import type { BulkUpdateSkipReason } from '@/lib/api/domains/plugins';

/** Why a bulk update or delete left a row alone (a delete also skips versions pipelines use). */
type BulkSkipReason = BulkUpdateSkipReason | 'in_use';

/** The skip groups, in the order the warning names them: each one's reasons and its sentence for `n` rows. */
const SKIP_GROUPS: ReadonlyArray<{ reasons: readonly BulkSkipReason[]; say: (n: number) => string }> = [
  { reasons: ['in_use'], say: (n) => `${n} still used by pipelines (delete each on its own to see which, then upgrade them)` },
  { reasons: ['frozen', 'listed'], say: (n) => `${n} published or under a publish request` },
  { reasons: ['managed_toolchain'], say: (n) => `${n} managed toolchain${n === 1 ? '' : 's'} (use the Toolchain console)` },
  { reasons: ['category_locked'], say: (n) => `${n} would move into or out of Security (PLUGIN_CATEGORY_LOCKED: publish a new plugin name instead)` },
];

/** The warning for the rows a bulk update or delete skipped (each reason, with its count), or null. */
export function bulkUpdateSkipSummary(skipped: ReadonlyArray<{ reason: BulkSkipReason }>, verb: string): string | null {
  if (skipped.length === 0) return null;
  const why = SKIP_GROUPS
    .map(({ reasons, say }) => {
      const n = skipped.filter((s) => reasons.includes(s.reason)).length;
      return n > 0 ? say(n) : null;
    })
    .filter(Boolean).join('; ');
  return `${skipped.length} not ${verb} — ${why}.`;
}

/** A skip warning stays up long enough to read every reason. */
const SKIP_TOAST_MS = 12_000;

interface Options {
  /** Re-read the list (and drop the cached catalog) after a write. */
  afterWrite: () => void;
  /** Report a failed batch on the list. */
  setError: (msg: string | null) => void;
}

export function usePluginBulkActions({ afterWrite, setError }: Options) {
  const toast = useToast();
  const selection = useRowSelection();
  const { selectedIds, clear: clearSelection } = selection;
  const [bulkLoading, setBulkLoading] = useState(false);
  // Gate bulk delete behind a confirmation modal (mirrors single-row delete's
  // DeleteConfirmModal), since the bulk action is destructive and irreversible.
  const [showBulkDelete, setShowBulkDelete] = useState(false);

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setBulkLoading(true);
    try {
      const res = await api.bulkDeletePlugins(Array.from(selectedIds));
      clearSelection();
      setShowBulkDelete(false);
      afterWrite();
      const deleted = res.data?.deleted ?? 0;
      const skipped = res.data?.skipped ?? [];
      if (deleted > 0) toast.success(`${deleted} plugin${deleted > 1 ? 's' : ''} deleted`);
      const skipNote = bulkUpdateSkipSummary(skipped, 'deleted');
      if (skipNote) toast.warning(skipNote, SKIP_TOAST_MS);
    } catch (err) {
      setError(formatError(err, 'Failed to delete plugins'));
    } finally {
      setBulkLoading(false);
    }
  };

  const handleBulkActivate = async (isActive: boolean) => {
    if (selectedIds.size === 0) return;
    setBulkLoading(true);
    try {
      const res = await api.bulkUpdatePlugins(Array.from(selectedIds), { isActive });
      clearSelection();
      afterWrite();
      // The server skips frozen/listed versions, managed toolchains and
      // category-locked rows rather than failing the batch: report what it changed.
      const count = res.data?.updated ?? 0;
      const skipped = res.data?.skipped ?? [];
      const verb = isActive ? 'activated' : 'deactivated';
      if (count > 0) toast.success(`${count} plugin${count === 1 ? '' : 's'} ${verb}`);
      const skipNote = bulkUpdateSkipSummary(skipped, verb);
      if (skipNote) toast.warning(skipNote, SKIP_TOAST_MS);
    } catch (err) {
      setError(formatError(err, `Failed to ${isActive ? 'activate' : 'deactivate'} plugins`));
    } finally {
      setBulkLoading(false);
    }
  };

  return { selection, selectedIds, clearSelection, bulkLoading, showBulkDelete, setShowBulkDelete, handleBulkDelete, handleBulkActivate };
}
