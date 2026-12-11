// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Storage & cleanup overview's cards. Each reads ONE cheap, read-only
 * summary through the shared query cache (its own key, a one-minute stale
 * window), so the cards load, fail and retry independently and a
 * back-navigation repaints without re-reading. None of them deletes anything:
 * the actions are links to the tool that does, which keeps its own preview,
 * in-use checks, step-up and undo.
 */

import { useRouter } from 'next/router';
import Link from 'next/link';
import { Boxes, FileBarChart, HardDrive, History, Package, Paperclip, Recycle, Users } from 'lucide-react';
import api from '@/lib/api';
import { useQuery } from '@/hooks/useQuery';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/Button';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import { useToast } from '@/components/ui/Toast';
import { formatError } from '@/lib/constants';
import { formatBytes } from '@/lib/format';
import {
  CLEANUP_LINKS, DELETED_RESOURCE_LINKS, STORAGE_CLEANUP_HREF, estimateAfterCleanup, purgeCountdown,
} from '@/lib/storage-cleanup';
import type { Query } from '@/lib/query-cache';
import type { StorageReclaimPlan } from '@/types/storage-reclaim';
import { AUTO_TIDY_MODE_LABELS, type TidySummaryView } from '@/types/plugin-tidy';
import type { ToolchainCleanupCandidate } from '@/types/toolchain';
import type {
  DeletedSummary, MessageAttachmentUsage, RegistryGcStatus, StakeholderReportUsage, StorageBreakdown,
} from '@/types/storage-cleanup';
import { ActionLink, CleanupCard, isForbidden, useReportStatus, type CleanupCardStatus } from './CleanupCard';

/** Long enough to cover navigating to a tool and back; short enough to follow a cleanup. */
const STALE_MS = 60_000;

/** A summary read: unwrap `data`, or throw so the card shows its Retry. */
function summary<T>(key: string, read: (signal: AbortSignal) => Promise<{ data?: T }>): Query<T> {
  return {
    key: `storage-cleanup/${key}`,
    staleMs: STALE_MS,
    run: async (signal) => {
      const res = await read(signal);
      if (!res?.data) throw new Error('The summary came back empty. Try again.');
      return res.data;
    },
  };
}

const QUERIES = {
  breakdown: () => summary<StorageBreakdown>('breakdown', (signal) => api.getStorageBreakdown({ signal })),
  reclaim: () => summary<StorageReclaimPlan>('reclaim', (signal) => api.getStorageReclaim({ signal })),
  tidy: () => summary<TidySummaryView>('tidy-summary', (signal) => api.getPluginTidySummary({ signal })),
  deleted: () => summary<DeletedSummary>('deleted', (signal) => api.getDeletedSummary({ signal })),
  attachments: () => summary<MessageAttachmentUsage>('attachments', (signal) => api.getMessageAttachmentUsage({ signal })),
  reports: () => summary<StakeholderReportUsage>('reports', (signal) => api.getStakeholderReportUsage({ signal })),
  toolchain: () => summary<{ candidates: ToolchainCleanupCandidate[] }>('toolchain', (signal) => api.getToolchainCleanup({ signal })),
  registryGc: () => summary<RegistryGcStatus>('registry-gc', (signal) => api.getRegistryGcStatus({ signal })),
};

/** The status a card reports, from its read and whether it found anything. */
function statusOf(loading: boolean, error: Error | null, hasWork: boolean | null): CleanupCardStatus {
  if (isForbidden(error)) return 'hidden';
  if (error) return 'error';
  if (loading || hasWork === null) return 'loading';
  return hasWork ? 'work' : 'empty';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Storage used (header)

/** Storage used against the quota, and roughly what it would be after the reclaimable versions go. */
export function StorageUsageCard({ canReadReclaim }: { canReadReclaim: boolean }) {
  const q = useQuery(QUERIES.breakdown());
  const reclaim = useQuery(QUERIES.reclaim(), { enabled: canReadReclaim });
  const b = q.data;
  const unlimited = b ? b.limit < 0 : false;
  const percent = b && b.used !== null && !unlimited && b.limit > 0 ? Math.min(100, Math.round((b.used / b.limit) * 100)) : null;
  const reclaimable = reclaim.data ? reclaim.data.reclaimableBytes : null;
  const after = b && reclaimable !== null && reclaimable > 0 ? estimateAfterCleanup(b.used, reclaimable) : null;
  return (
    <CleanupCard title="Storage used" icon={HardDrive} testId="cleanup-card-usage" loading={q.loading && !b} error={q.error} onRetry={q.refetch}>
      {b && (b.used === null ? (
        <p className="text-fg-muted">Storage could not be measured just now. Try again shortly.</p>
      ) : (
        <div className="space-y-2">
          <p className="text-lg font-medium tabular-nums">
            {unlimited ? `${formatBytes(b.used)} used · no limit` : `${formatBytes(b.used)} of ${formatBytes(b.limit)}`}
          </p>
          {percent !== null && (
            <div
              role="meter"
              aria-label="Storage used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-valuetext={`${percent}% of the storage quota`}
              className="h-2 w-full overflow-hidden rounded-full bg-surface-muted"
            >
              <div className={`h-full rounded-full ${percent >= 90 ? 'bg-danger' : percent >= 75 ? 'bg-warning' : 'bg-brand'}`} style={{ width: `${percent}%` }} />
            </div>
          )}
          {after !== null && (
            <p className="text-fg-muted">
              About {formatBytes(after)} after cleanup, if every version listed under Storage reclaim is retired.
            </p>
          )}
          <p className="text-xs text-fg-subtle">Registry storage, counting each image layer once. It is the figure your storage quota is enforced on.</p>
        </div>
      ))}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Team storage (a parent org's admins)

/** The org's own storage and each team's, each team openable. Nothing for a flat org. */
export function TeamStorageCard({ readOnly }: { readOnly: boolean }) {
  const q = useQuery(QUERIES.breakdown());
  const { switchOrganization } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const b = q.data;
  // The header card owns this read's error; an org without teams has nothing to break down.
  if (q.error || !b || b.teams.length === 0) return null;
  const open = async (team: { orgId: string; name: string }) => {
    try {
      await switchOrganization(team.orgId);
      toast.success(`Switched to ${team.name}`);
      void router.replace(STORAGE_CLEANUP_HREF);
    } catch (err) {
      toast.error(`Couldn't open ${team.name}: ${formatError(err, 'the switch was refused')}`);
    }
  };
  return (
    <CleanupCard
      title="Team storage"
      icon={Users}
      testId="cleanup-card-teams"
      loading={false}
      error={null}
      onRetry={q.refetch}
      footer={<ActionLink href={CLEANUP_LINKS.teams} label="Manage teams" />}
    >
      <p className="mb-2 text-fg-muted">Teams share this organization&apos;s storage quota. Open a team to see what it can clean up.</p>
      <ul className="divide-y divide-default" aria-label="Storage by team">
        <li className="flex items-center justify-between gap-3 py-1.5">
          <span>This organization</span>
          <span className="tabular-nums">{b.own === null ? 'Not measured' : formatBytes(b.own)}</span>
        </li>
        {b.teams.map((t) => (
          <li key={t.orgId} className="flex items-center justify-between gap-3 py-1.5">
            <span className="min-w-0 flex-1 truncate">{t.name}</span>
            <span className="tabular-nums text-fg-muted">{t.bytes === null ? 'Not measured' : formatBytes(t.bytes)}</span>
            <Button
              variant="ghost"
              size="xs"
              disabled={readOnly}
              title={readOnly ? READ_ONLY_REASON : undefined}
              aria-label={`Open ${t.name}`}
              onClick={() => { void open(t); }}
            >
              Open
            </Button>
          </li>
        ))}
      </ul>
      {b.truncated && <p className="mt-2 text-xs text-fg-subtle">Showing the first 200 teams.</p>}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Old plugin versions + auto-tidy

const SOURCE_LABEL = { preview: 'Last preview', run: 'Last daily run' } as const;

/**
 * Stale plugin versions from the LAST tidy computation (stored by the preview
 * and the daily run — the preview itself is never run from here: it is slow),
 * what can be freed right now, and the auto-tidy setting.
 */
export function PluginVersionsCard({ readOnly }: { readOnly: boolean }) {
  const tidy = useQuery(QUERIES.tidy());
  const reclaim = useQuery(QUERIES.reclaim());
  const view = tidy.data;
  const plan = reclaim.data;
  const eligible = plan ? plan.candidates.filter((c) => c.eligible).length : 0;
  const hasWork = view && (plan || reclaim.error)
    ? (view.last?.staleVersions ?? 0) > 0 || (plan?.reclaimableBytes ?? 0) > 0
    : null;
  useReportStatus('plugin-versions', statusOf(tidy.loading, tidy.error, hasWork));
  const last = view?.last ?? null;
  return (
    <CleanupCard
      title="Old plugin versions"
      icon={Package}
      testId="cleanup-card-plugin-versions"
      loading={tidy.loading && !view}
      error={tidy.error}
      onRetry={tidy.refetch}
      footer={<ActionLink href={CLEANUP_LINKS.tidy} label="Preview tidy" />}
    >
      {view && (
        <div className="space-y-3">
          <p>
            {last ? (
              <>
                {SOURCE_LABEL[last.source]} <RelativeTime value={last.generatedAt} />:{' '}
                {plural(last.staleVersions, 'stale version')}, {last.retiring.toLocaleString()} to delete
                {last.bytesFreed !== null ? `, frees ${formatBytes(last.bytesFreed)}` : ' (size not measured)'}.
              </>
            ) : (
              <span className="text-fg-muted">No tidy figures yet. Open the preview to compute them.</span>
            )}
          </p>
          <div>
            {reclaim.error ? (
              <RetryError message={formatError(reclaim.error)} onRetry={reclaim.refetch} />
            ) : reclaim.loading && !plan ? (
              <p className="text-fg-subtle" role="status">Measuring storage…</p>
            ) : plan && plan.reclaimableBytes > 0 ? (
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span>You can free {formatBytes(plan.reclaimableBytes)} across {plural(eligible, 'version')} now.</span>
                <ActionLink href={CLEANUP_LINKS.storageReclaim} label="Review versions" write readOnly={readOnly} />
              </p>
            ) : (
              <p className="text-fg-muted">No version images to free right now.</p>
            )}
            {plan?.incomplete && <p className="mt-1 text-xs text-fg-subtle">Some images could not be measured, so this is a lower bound.</p>}
          </div>
          <p className="flex flex-wrap items-baseline gap-x-2 text-fg-muted">
            <span>Auto-tidy: {AUTO_TIDY_MODE_LABELS[view.settings.autoTidy]} · stale after {view.settings.staleAfterDays} days.</span>
            {view.canEdit && <ActionLink href={CLEANUP_LINKS.tidy} label="Change auto-tidy" write readOnly={readOnly} />}
          </p>
          {!view.operatorEnabled && view.settings.autoTidy !== 'off' && (
            <p className="text-xs text-fg-subtle">The daily tidy job is off on this installation; previews still work.</p>
          )}
        </div>
      )}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Recently deleted

/** Restorable deleted items per resource, each with its purge countdown. */
export function DeletedItemsCard({ readOnly }: { readOnly: boolean }) {
  const q = useQuery(QUERIES.deleted());
  const d = q.data;
  const rows = d ? d.resources.filter((r) => r.status === 'unavailable' || r.count > 0) : [];
  const nothingVisible = d !== null && d.resources.length === 0;
  useReportStatus('deleted', nothingVisible ? 'hidden' : statusOf(q.loading, q.error, d ? rows.some((r) => r.count > 0) : null));
  // The viewer may read none of the resources: there is nothing this card could say.
  if (nothingVisible) return null;
  return (
    <CleanupCard
      title="Recently deleted"
      icon={History}
      testId="cleanup-card-deleted"
      loading={q.loading && !d}
      error={q.error}
      onRetry={q.refetch}
      footer={d ? <p className="text-xs text-fg-subtle">Deleted items are kept {d.retentionDays} days after deletion, then permanently deleted. Restore or purge them from each list{readOnly ? ' (needs a writable session)' : ''}.</p> : null}
    >
      {d && (rows.length === 0 ? (
        <p className="text-fg-muted">Nothing to restore.</p>
      ) : (
        <ul className="divide-y divide-default" aria-label="Restorable deleted items">
          {rows.map((r) => {
            const link = DELETED_RESOURCE_LINKS[r.resource];
            if (r.status === 'unavailable') {
              return <li key={r.resource} className="py-1.5 text-fg-muted"><span>{`${link.label}: couldn't load`}</span></li>;
            }
            const countdown = purgeCountdown(r.soonestPurgeAt);
            return (
              <li key={r.resource} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                <Link href={link.href} className="font-medium text-brand underline-offset-2 hover:underline">{link.label}</Link>
                <span className="tabular-nums">{r.capped ? `${r.count}+` : r.count.toLocaleString()}</span>
                {countdown && <span className="basis-full text-xs text-fg-muted">The first is {countdown}.</span>}
              </li>
            );
          })}
        </ul>
      ))}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Message attachments

/** Files attached to messages (this viewer's view), and those on deleted messages awaiting purge. */
export function AttachmentsCard({ readOnly }: { readOnly: boolean }) {
  const q = useQuery(QUERIES.attachments());
  const a = q.data;
  useReportStatus('attachments', statusOf(q.loading, q.error, a ? a.count + a.deleted.count > 0 : null));
  return (
    <CleanupCard
      title="Message attachments"
      icon={Paperclip}
      testId="cleanup-card-attachments"
      loading={q.loading && !a}
      error={q.error}
      onRetry={q.refetch}
      footer={<ActionLink href={CLEANUP_LINKS.attachments} label="Open messages" write readOnly={readOnly} />}
    >
      {a && (a.count + a.deleted.count === 0 ? (
        <p className="text-fg-muted">No attached files.</p>
      ) : (
        <div className="space-y-1">
          <p>{plural(a.count, 'file')} · {formatBytes(a.bytes)} on messages you can see.</p>
          {a.deleted.count > 0 && (
            <p className="text-fg-muted">
              {plural(a.deleted.count, 'file')} ({formatBytes(a.deleted.bytes)}) on deleted messages, removed when those are purged.
            </p>
          )}
          <p className="text-xs text-fg-subtle">Deleting a message, then purging it, removes its files.</p>
        </div>
      ))}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Stakeholder reports

/** Stored report runs (they have no automatic expiry) and live share links. */
export function ReportsCard({ readOnly }: { readOnly: boolean }) {
  const q = useQuery(QUERIES.reports());
  const r = q.data;
  useReportStatus('reports', statusOf(q.loading, q.error, r ? r.runs > 0 || r.activeShareLinks > 0 : null));
  return (
    <CleanupCard
      title="Stakeholder reports"
      icon={FileBarChart}
      testId="cleanup-card-reports"
      loading={q.loading && !r}
      error={q.error}
      onRetry={q.refetch}
      footer={<ActionLink href={CLEANUP_LINKS.reports} label="Open stakeholder reports" write readOnly={readOnly} />}
    >
      {r && (r.runs === 0 && r.activeShareLinks === 0 ? (
        <p className="text-fg-muted">No stored report runs.</p>
      ) : (
        <div className="space-y-1">
          <p>
            {plural(r.runs, 'stored run')} ({formatBytes(r.snapshotBytes)}) across {plural(r.definitions, 'report')}
            {r.oldestRunAt ? <>, the oldest <RelativeTime value={r.oldestRunAt} /></> : null}.
          </p>
          <p className="text-fg-muted">{plural(r.activeShareLinks, 'active share link')}.</p>
          <p className="text-xs text-fg-subtle">Runs are kept until their report is deleted; revoke share links you no longer need.</p>
        </div>
      ))}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Toolchain releases (system org, toolchain:operate)

/** Managed toolchain releases the console's Cleanup would remove. */
export function ToolchainCard({ readOnly }: { readOnly: boolean }) {
  const q = useQuery(QUERIES.toolchain());
  const t = q.data;
  const oldest = t?.candidates.reduce<string | null>((min, c) => (min === null || c.createdAt < min ? c.createdAt : min), null) ?? null;
  useReportStatus('toolchain', statusOf(q.loading, q.error, t ? t.candidates.length > 0 : null));
  return (
    <CleanupCard
      title="Toolchain releases"
      icon={Boxes}
      testId="cleanup-card-toolchain"
      loading={q.loading && !t}
      error={q.error}
      onRetry={q.refetch}
      footer={<ActionLink href={CLEANUP_LINKS.toolchainCleanup} label="Open Toolchain cleanup" write readOnly={readOnly} />}
    >
      {t && (t.candidates.length === 0 ? (
        <p className="text-fg-muted">No releases eligible for cleanup.</p>
      ) : (
        <p>
          {plural(t.candidates.length, 'release')} eligible for cleanup
          {oldest ? <>, the oldest built <RelativeTime value={oldest} /></> : null}.
        </p>
      ))}
    </CleanupCard>
  );
}

// ---------------------------------------------------------------------------
// Registry GC (registry:purge — superadmins)

const OUTCOME_LABEL = { success: 'succeeded', partial: 'partly failed', failed: 'failed', aborted: 'was stopped' } as const;

/** The registry GC's schedule, its last run and the images past retention at its last dry run. */
export function RegistryGcCard({ readOnly }: { readOnly: boolean }) {
  const q = useQuery(QUERIES.registryGc());
  const g = q.data;
  const pastRetention = g?.lastPreview?.candidates ?? 0;
  useReportStatus('registry-gc', statusOf(q.loading, q.error, g ? pastRetention > 0 : null));
  return (
    <CleanupCard
      title="Registry garbage collection"
      icon={Recycle}
      testId="cleanup-card-registry-gc"
      loading={q.loading && !g}
      error={q.error}
      onRetry={q.refetch}
      footer={<ActionLink href={CLEANUP_LINKS.registryGc} label="Open registry GC" write readOnly={readOnly} />}
    >
      {g && (
        <div className="space-y-2">
          <p className="text-fg-muted">
            {g.scheduler.enabled
              ? `Every ${g.scheduler.intervalHours} h, images older than ${g.scheduler.maxAgeDays} days are removed.`
              : 'Scheduled GC is off; runs are manual.'}
          </p>
          <p>
            {g.lastRun ? (
              <>
                Last run <RelativeTime value={g.lastRun.finishedAt} /> ({g.lastRun.trigger}, {OUTCOME_LABEL[g.lastRun.outcome]}):{' '}
                {plural(g.lastRun.manifestsDeleted, 'image')} deleted
                {g.lastRun.bytesFreed !== null ? `, ${formatBytes(g.lastRun.bytesFreed)} freed` : ''}.
              </>
            ) : 'No GC run recorded yet.'}
          </p>
          {g.lastPreview && (
            <p>
              {plural(g.lastPreview.candidates, 'image')} past retention in {g.lastPreview.prefix} at the last dry run (<RelativeTime value={g.lastPreview.finishedAt} />).
            </p>
          )}
          {g.protectedTags.length > 0 && (
            <p className="text-xs text-fg-subtle">Never removed by age: images tagged {g.protectedTags.join(', ')}.</p>
          )}
        </div>
      )}
    </CleanupCard>
  );
}
