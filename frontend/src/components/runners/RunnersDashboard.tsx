// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { Server } from 'lucide-react';
import { RUNNER_UPGRADE_UI_POLL_MS, type RunnerUpgradeDto } from '@pipeline-builder/api-core/pipeline-runners';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { Badge } from '@/components/ui/Badge';
import { Callout } from '@/components/ui/Callout';
import type { Column } from '@/components/ui/DataTable';
import { DataTable } from '@/components/ui/DataTable';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { ResourceList } from '@/components/ui/ResourceList';
import { StatCard } from '@/components/ui/StatCard';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import { usePolling } from '@/hooks/usePolling';
import api from '@/lib/api';
import type { PipelineRunner, PipelineRunnersDto } from '@/lib/api/domains/pipelines';
import { ApiError } from '@/lib/api/errors';
import {
  RUNNERS_UNAVAILABLE_COPY, connectorSecondary, isLiveRunner, isUpgradeInFlight, runnerBadge, runnerUpgradeControl, runnerWriteErrorMessage,
} from '@/lib/pipeline-runners';
import { RunnerUpgradeAction, RunnerUpgradeDetails } from './RunnerUpgradeAction';
import { RunnerVersionCell } from './RunnerVersionCell';

/** One table row: an own connector, or a parent's shared one (read-only). */
type Row = PipelineRunner & { managedBy: string | null };

/** Refusals after which the list itself is stale (the connector changed under the page). */
const REFETCH_ON: ReadonlySet<string> = new Set(['RUNNER_UP_TO_DATE', 'RUNNER_UPGRADE_UNSUPPORTED', 'RUNNER_UPGRADE_TOO_NEW', 'RUNNER_UPGRADE_TARGET_UNKNOWN']);

/** Narrow columns a phone drops (the table still scrolls sideways for the rest). */
const WIDE_ONLY = 'hidden md:table-cell';

/**
 * Account connectors: the org's connectors (own, and a parent's shared ones,
 * read-only "Managed by" their owner) with their version against the org's
 * target, health, last delivery and pipelines, and each own connector's
 * upgrade: one click (a step-up, then the upgrade followed in a row under the
 * connector, polled every {@link RUNNER_UPGRADE_UI_POLL_MS}), "available
 * from" while the release is too new, or the setup-account command to run by
 * hand. Configuration (rename, share, test, revoke) stays in Settings.
 */
export function RunnersDashboard({ readOnly }: { readOnly: boolean }) {
  const toast = useToast();
  // The list is the ACTIVE org's, and the page stays mounted across an org
  // switch: re-read it then, and drop what was held for the previous org.
  const orgId = useAuth().user?.organizationId;
  const read = useFetch(async (signal): Promise<PipelineRunnersDto | null> => (await api.getPipelineRunners({ signal })).data ?? null, [orgId]);
  // Upgrades newer than the list's (from the POST and the polls), until the list catches up.
  const [latest, setLatest] = useState<Record<string, RunnerUpgradeDto>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<PipelineRunner | null>(null);
  const [seededFor, setSeededFor] = useState(orgId);
  if (seededFor !== orgId) {
    setSeededFor(orgId);
    setLatest({});
    setExpanded(new Set());
    setPending(null);
  }

  const dto = read.data;
  const own: PipelineRunner[] = (dto?.own ?? []).map((r) => ({ ...r, upgrade: latest[r.id] ?? r.upgrade }));
  const now = Date.now();
  const following = own.filter((r) => isUpgradeInFlight(r.upgrade));

  const toggle = (id: string, open?: boolean) => setExpanded((prev) => {
    const next = new Set(prev);
    if (open ?? !next.has(id)) next.add(id); else next.delete(id);
    return next;
  });

  usePolling(async () => {
    for (const r of following) {
      let u: RunnerUpgradeDto | null | undefined;
      try {
        u = (await api.getPipelineRunnerUpgrade(r.id)).data;
      } catch {
        continue; // A failed poll is retried at the next tick.
      }
      if (!u) continue;
      setLatest((prev) => ({ ...prev, [r.id]: u }));
      if (isUpgradeInFlight(u)) continue;
      if (u.status === 'succeeded') {
        toast.success(`${r.label} was upgraded to ${u.targetVersion}`);
      } else {
        toast.error(`The upgrade of ${r.label} failed`);
        toggle(r.id, true);
      }
      await read.refetch();
      setLatest((prev) => {
        const next = { ...prev };
        delete next[r.id];
        return next;
      });
    }
  }, RUNNER_UPGRADE_UI_POLL_MS, { enabled: following.length > 0 });

  const start = useMutation({
    fn: async (r: PipelineRunner, stepUpToken: string) => {
      const res = await api.upgradePipelineRunner(r.id, stepUpToken);
      if (!res.success || !res.data) throw new Error(res.message || 'The upgrade was refused');
      return res.data;
    },
    scopeKey: orgId,
    formatError: (e) => runnerWriteErrorMessage(e, 'Could not start the upgrade'),
    onSuccess: (u, r) => {
      const { reused: _reused, ...upgrade } = u;
      setLatest((prev) => ({ ...prev, [r.id]: upgrade }));
      toast.success(u.reused ? `${r.label} is already upgrading` : `Upgrading ${r.label} to ${u.targetVersion}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code && REFETCH_ON.has(e.code)) void read.refetch();
    },
  });

  if (read.error && !dto && read.error instanceof ApiError && read.error.code === 'RUNNERS_UNAVAILABLE') {
    const reason = read.error.details?.reason;
    const c = RUNNERS_UNAVAILABLE_COPY[typeof reason === 'string' && Object.hasOwn(RUNNERS_UNAVAILABLE_COPY, reason) ? reason as keyof typeof RUNNERS_UNAVAILABLE_COPY : 'paused'];
    return <div data-testid="runners-unavailable"><Callout variant="warning" title={c.title}>{c.body}</Callout></div>;
  }

  const rows: Row[] = [
    ...own.filter(isLiveRunner).map((r) => ({ ...r, managedBy: null })),
    ...(dto?.inherited ?? []).filter(isLiveRunner).map((r) => ({ ...r, managedBy: r.fromOrgName })),
  ];
  const controlOf = (r: Row) => runnerUpgradeControl(r, now);
  const ownLive = rows.filter((r) => !r.managedBy);
  const summary = {
    total: rows.length,
    upToDate: rows.filter((r) => !r.updateAvailable && !!r.latestVersion && !!r.version).length,
    updateAvailable: rows.filter((r) => r.updateAvailable).length,
    upgrading: ownLive.filter((r) => isUpgradeInFlight(r.upgrade)).length,
  };

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: 'Name',
      render: (r) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm text-fg">{r.label}</span>
            {r.isDefault && <Badge color="green">Default</Badge>}
          </div>
          <div className="text-xs text-fg-muted">{r.managedBy ? `Managed by ${r.managedBy}` : (connectorSecondary(r) ?? 'Account not reported yet')}</div>
        </div>
      ),
      sortValue: (r) => r.label.toLowerCase(),
    },
    { id: 'version', header: 'Version', render: (r) => <RunnerVersionCell version={r.version} latestVersion={r.latestVersion} updateAvailable={r.updateAvailable} /> },
    {
      id: 'health',
      header: 'Health',
      render: (r) => { const b = runnerBadge(r); return <Badge color={b.color}>{b.label}</Badge>; },
    },
    {
      id: 'lastDelivery',
      header: 'Last delivery',
      headerClassName: WIDE_ONLY,
      cellClassName: `${WIDE_ONLY} text-sm text-fg-muted`,
      render: (r) => <RelativeTime value={r.lastDeliveryAt} fallback="Never" />,
      sortValue: (r) => r.lastDeliveryAt,
    },
    {
      id: 'pipelines',
      header: 'Pipelines',
      headerClassName: WIDE_ONLY,
      cellClassName: `${WIDE_ONLY} text-sm font-mono`,
      render: (r) => r.pipelineCount,
      sortValue: (r) => r.pipelineCount,
    },
    {
      id: 'action',
      header: 'Upgrade',
      render: (r) => (r.managedBy
        ? <span className="text-xs text-fg-muted">Upgraded by its owner</span>
        : (
          <RunnerUpgradeAction
            runner={r}
            control={controlOf(r)}
            readOnly={readOnly}
            locked={start.pending}
            expanded={expanded.has(r.id)}
            onToggle={() => toggle(r.id)}
            onUpgrade={() => { start.reset(); setPending(r); }}
          />
        )),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="runner-summary">
        <StatCard label="Connectors" value={dto ? summary.total : null} />
        <StatCard label="Up to date" value={dto ? summary.upToDate : null} />
        <StatCard label="Update available" value={dto ? summary.updateAvailable : null} />
        <StatCard label="Upgrading" value={dto ? summary.upgrading : null} />
      </div>

      {start.error && <ErrorAlert message={start.error} onDismiss={start.reset} />}

      <ResourceList<Row>
        loading={read.loading && !dto}
        error={read.error && !dto ? read.error : null}
        onRefresh={read.refetch}
        isEmpty={!!dto && rows.length === 0}
        errorTitle="Could not load the account connectors"
        emptyState={{
          icon: Server,
          title: 'No account connectors',
          description: 'Install one in each AWS account your pipelines deploy to: Connector settings shows the command.',
        }}
      >
        <DataTable
          data={rows}
          columns={columns}
          isLoading={read.loading && !dto}
          animated={false}
          getRowKey={(r) => r.id}
          renderExpanded={(r) => {
            if (r.managedBy) return null;
            const control = controlOf(r);
            return control.kind === 'progress' || expanded.has(r.id) ? <RunnerUpgradeDetails runner={r} control={control} /> : null;
          }}
          emptyState={{ icon: Server, title: 'No account connectors', description: 'Install one in each AWS account your pipelines deploy to.' }}
        />
      </ResourceList>

      {pending && (
        <StepUpModal
          title={`Upgrade ${pending.label} to ${pending.latestVersion}?`}
          action={`Upgrade the account connector ${pending.label}`}
          details={(
            <div className="space-y-2">
              <p>
                The connector&apos;s own AWS account runs the upgrade: it downloads pipeline-manager {pending.latestVersion} from
                npm, checks its signature and build provenance, then updates the connector&apos;s stack and code.
              </p>
              <p>Deploys through it pause until it finishes, usually within 10 minutes. Starting and stopping pipelines keeps working.</p>
            </div>
          )}
          onConfirmed={async (stepUpToken) => { await start.run(pending, stepUpToken); }}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}
