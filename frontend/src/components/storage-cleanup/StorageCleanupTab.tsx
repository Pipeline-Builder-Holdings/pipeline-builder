// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { Archive, History } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { EmptyState } from '@/components/ui/EmptyState';
import { ReadOnlyNotice } from '@/components/ui/ReadOnlyNotice';
import { TabbedLayout as DashboardLayout } from '@/components/ui/TabbedPage';
import { hasPermission } from '@/lib/auth-helpers';
import { isSystemOrgActive } from '@/lib/ecosystem-access';
import { CLEANUP_LINKS, visibleCleanupCards, type CleanupCardId } from '@/lib/storage-cleanup';
import { CleanupStatusContext, type CleanupCardStatus } from './CleanupCard';
import {
  AttachmentsCard, DeletedItemsCard, PluginVersionsCard, RegistryGcCard, ReportsCard, StorageUsageCard,
  TeamStorageCard, ToolchainCard,
} from './cards';

/** The cards whose emptiness makes up "Nothing to clean up" (the usage and team cards only inform). */
const RECLAIM_CARDS: readonly CleanupCardId[] = ['plugin-versions', 'deleted', 'attachments', 'reports', 'toolchain', 'registry-gc'];

/**
 * Usage & billing → Storage & cleanup: one overview of every cleanup tool.
 *
 * It SUMMARIZES and LINKS — it never adds a second way to delete. Each card
 * shows what its tool could reclaim and links to it; the tool keeps its own
 * preview, in-use checks, step-up and undo. Each card is gated on its tool's
 * own permission (lib/storage-cleanup.ts) and loads on its own, so one slow
 * or failing summary never blocks the rest.
 */
export default function StorageCleanupTab() {
  const { user, isReadOnly, isAdmin, isSuperAdmin } = useAuthGuard();
  // READ gates (the raw permission, which a read-only session still holds):
  // looking is allowed under impersonation; the write links say they need a
  // writable session instead.
  const cards = useMemo(() => new Set(visibleCleanupCards({
    hasPermission: (p) => hasPermission(user, p),
    isSystemOrg: isSystemOrgActive(user),
    isOrgAdmin: isAdmin || isSuperAdmin,
  })), [user, isAdmin, isSuperAdmin]);
  const canAudit = hasPermission(user, 'audit:read');

  const [statuses, setStatuses] = useState<Partial<Record<CleanupCardId, CleanupCardStatus>>>({});
  const report = useCallback((id: CleanupCardId, status: CleanupCardStatus) => {
    setStatuses((prev) => (prev[id] === status ? prev : { ...prev, [id]: status }));
  }, []);
  const reporting = RECLAIM_CARDS.filter((id) => cards.has(id));
  const nothingToDo = reporting.length > 0
    && reporting.every((id) => statuses[id] === 'empty' || statuses[id] === 'hidden');

  return (
    <DashboardLayout title="Storage & cleanup" subtitle="What can be reclaimed, and the tool that does it">
      <CleanupStatusContext.Provider value={report}>
        <div className="space-y-4">
          <ReadOnlyNotice show={isReadOnly} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-prose text-sm text-fg-muted">
              A summary of everything you can clean up. Nothing is deleted from this page: each card links to the
              tool that does it, with its own preview and undo.
            </p>
            {canAudit && (
              <Link href={CLEANUP_LINKS.audit} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand underline-offset-2 hover:underline">
                <History className="h-4 w-4" aria-hidden />
                Recent cleanup activity
              </Link>
            )}
          </div>

          {cards.has('usage') && <StorageUsageCard canReadReclaim={hasPermission(user, 'plugins:read')} />}

          {nothingToDo && (
            <EmptyState
              compact
              icon={Archive}
              title="Nothing to clean up"
              description="No old versions, deleted items or stored files are waiting to be reclaimed."
            />
          )}

          {/* One column on a phone, two from tablet width. */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {cards.has('teams') && <TeamStorageCard readOnly={isReadOnly} />}
            {cards.has('plugin-versions') && <PluginVersionsCard readOnly={isReadOnly} />}
            {cards.has('deleted') && <DeletedItemsCard readOnly={isReadOnly} />}
            {cards.has('attachments') && <AttachmentsCard readOnly={isReadOnly} />}
            {cards.has('reports') && <ReportsCard readOnly={isReadOnly} />}
            {cards.has('toolchain') && <ToolchainCard readOnly={isReadOnly} />}
            {cards.has('registry-gc') && <RegistryGcCard readOnly={isReadOnly} />}
          </div>
        </div>
      </CleanupStatusContext.Provider>
    </DashboardLayout>
  );
}
