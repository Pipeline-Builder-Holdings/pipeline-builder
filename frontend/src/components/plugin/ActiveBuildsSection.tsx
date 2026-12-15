// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useRef, useState } from 'react';
import { Hammer, RefreshCw } from 'lucide-react';
import { toServerPage } from '@/components/build-queue/server-page';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Pagination } from '@/components/ui/Pagination';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { SectionCard } from '@/components/ui/SectionCard';
import { useToast } from '@/components/ui/Toast';
import { useServerPagination } from '@/hooks/useServerPagination';
import api from '@/lib/api';
import type { ActiveBuildJob } from '@/lib/api/domains/plugins';
import { ApiError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';

/** One row's identity: job ids repeat across tier queues. */
const rowKey = (job: ActiveBuildJob): string => `${job.tier}:${job.id}`;

/** Why a cancel was refused, in the org's terms. */
function cancelError(err: unknown): string {
  if (err instanceof ApiError && err.statusCode === 404) return 'That build is no longer in the queue — the list has been refreshed.';
  if (err instanceof ApiError && err.code === 'PLUGIN_BUILD_NOT_CANCELLABLE') return 'That build already finished, so it can no longer be cancelled.';
  return formatError(err, 'Failed to cancel build');
}

/**
 * The org's plugin builds still queued or running (`GET /plugins/queue/active`),
 * each with Cancel behind a confirm. A queued build is removed and its plugin
 * slot refunded; a running one is stopped by its worker within seconds.
 * Rendered by {@link OrgFailedBuildsPanel}, so it has the same audience
 * (`plugins:write`; a system-org queue operator sees every org's builds).
 */
export function ActiveBuildsSection({ seesEveryOrg = false }: { seesEveryOrg?: boolean }) {
  const toast = useToast();
  const [target, setTarget] = useState<ActiveBuildJob | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  // Synchronous twin of `pending`: a double confirm must not cancel twice.
  const inFlight = useRef(new Set<string>());

  const active = useServerPagination<ActiveBuildJob, Record<string, never>>(
    async ({ offset, limit, signal }) => {
      const res = await api.getQueueActive({ offset, limit }, { signal });
      return toServerPage<ActiveBuildJob>(res.data?.jobs, res.data?.pagination, offset, limit);
    },
    {},
  );
  const { refetch } = active;

  const cancel = useCallback(async (job: ActiveBuildJob) => {
    const key = rowKey(job);
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setPending((prev) => new Set(prev).add(key));
    try {
      const res = await api.cancelBuild(job.id, job.tier);
      toast.success(res.data?.outcome === 'removed'
        ? 'Build cancelled; its plugin slot was returned'
        : 'Cancelling the running build — it stops within a few seconds');
    } catch (err) {
      toast.error(cancelError(err));
    } finally {
      inFlight.current.delete(key);
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      refetch();
    }
  }, [toast, refetch]);

  const scope = seesEveryOrg ? 'every organization\'s' : 'your organization\'s';

  return (
    <SectionCard
      icon={Hammer}
      title="Active builds"
      description={`Plugin builds of ${scope} that are queued or running. Cancel removes a queued build and returns its plugin slot, or stops a running one.`}
      actions={<Button variant="ghost" size="sm" onClick={refetch} aria-label="Refresh active builds"><RefreshCw className="h-4 w-4" /></Button>}
    >
      {active.error
        ? <RetryError message={formatError(active.error, 'Failed to fetch active builds')} onRetry={refetch} />
        : active.items.length === 0
          ? <p className="text-sm text-muted" data-testid="active-builds-empty">{active.loading ? 'Loading…' : 'No builds are queued or running.'}</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="active-builds">
                <thead>
                  <tr className="text-left text-muted">
                    <th className="py-2 pr-4 font-medium">Plugin</th>
                    <th className="py-2 pr-4 font-medium">State</th>
                    <th className="py-2 pr-4 font-medium">Size</th>
                    <th className="py-2 pr-4 font-medium">Queued</th>
                    <th className="py-2 pr-4 font-medium">Started</th>
                    <th className="py-2 font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {active.items.map((job) => {
                    const busy = pending.has(rowKey(job)) || job.cancelRequested;
                    return (
                      <tr key={rowKey(job)} className="border-t border-default">
                        <td className="py-2 pr-4">
                          <span className="font-medium">{job.pluginName ?? '—'}</span>
                          {job.version && <span className="ml-1 text-muted">{job.version}</span>}
                        </td>
                        <td className="py-2 pr-4">
                          {job.cancelRequested
                            ? <Badge color="yellow">cancelling</Badge>
                            : <Badge color={job.state === 'active' ? 'blue' : 'gray'}>{job.state === 'active' ? 'running' : job.state}</Badge>}
                        </td>
                        <td className="py-2 pr-4">{job.buildSize} · {job.buildClass}</td>
                        <td className="py-2 pr-4"><RelativeTime value={job.enqueuedAt} /></td>
                        <td className="py-2 pr-4"><RelativeTime value={job.startedAt} /></td>
                        <td className="py-2 text-right">
                          <Button variant="danger-outline" size="xs" disabled={busy} onClick={() => setTarget(job)}>
                            {busy ? 'Cancelling…' : 'Cancel'}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {active.pagination.total > active.pagination.limit && (
                <div className="mt-3">
                  <Pagination pagination={active.pagination} onPageChange={active.setOffset} onPageSizeChange={active.setLimit} />
                </div>
              )}
            </div>
          )}

      {target && (
        <ConfirmDialog
          title="Cancel build?"
          confirmLabel="Cancel build"
          loading={pending.has(rowKey(target))}
          onConfirm={async () => { await cancel(target); setTarget(null); }}
          onCancel={() => setTarget(null)}
        >
          <p>
            {target.state === 'active'
              ? <>The running build of <strong>{target.pluginName ?? 'this plugin'}</strong> is stopped and fails as cancelled. No version is stored, and its plugin slot is returned.</>
              : <>The queued build of <strong>{target.pluginName ?? 'this plugin'}</strong> is removed before it runs, and its plugin slot is returned.</>}
          </p>
        </ConfirmDialog>
      )}
    </SectionCard>
  );
}
