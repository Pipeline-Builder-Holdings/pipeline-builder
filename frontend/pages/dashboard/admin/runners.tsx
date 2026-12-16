// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform → Runner fleet (system org).
 *
 * Every organization's non-revoked account connectors: version against the
 * owning org's OWN effective toolchain target, health, last delivery and the
 * latest upgrade — never a function URL or an AWS account id (the home region
 * only). Totals over the whole fleet, one filter (outdated, upgrading, upgrade
 * failed, unreachable) sent to the server, paged; each org links to its
 * drill-down. Read-only: upgrades are the owning org's click. Reads with
 * `orgs:read` (system org).
 */

import { useState } from 'react';
import Link from 'next/link';
import { Server } from 'lucide-react';
import type { RunnerFleetRowDto } from '@pipeline-builder/api-core/pipeline-runners';
import { RunnerVersionCell } from '@/components/runners/RunnerVersionCell';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { LoadingPage } from '@/components/ui/Loading';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { StatCard } from '@/components/ui/StatCard';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import type { RunnerFleetListQuery } from '@/lib/api/domains/pipelines';
import { formatError } from '@/lib/constants';
import { runnerBadge, runnerUpgradeErrorCopy } from '@/lib/pipeline-runners';
import { adminOrgHref } from '@/lib/admin-org-href';

const PAGE_SIZE = 50;

/** The table's filter, as one select (each maps to one query parameter). */
const FILTERS = {
  all: { label: 'All connectors', query: {} },
  outdated: { label: 'Outdated', query: { outdated: true } },
  upgrading: { label: 'Upgrading', query: { upgrade: 'running' } },
  failed: { label: 'Upgrade failed', query: { upgrade: 'failed' } },
  unreachable: { label: 'Unreachable', query: { health: 'unreachable' } },
} as const satisfies Record<string, { label: string; query: RunnerFleetListQuery }>;
type FilterId = keyof typeof FILTERS;

const WIDE_ONLY = 'hidden md:table-cell';

/** A row's latest upgrade, as one line. */
function UpgradeCell({ u }: { u: RunnerFleetRowDto['upgrade'] }) {
  if (!u) return <span className="text-fg-subtle">—</span>;
  if (u.status === 'requested' || u.status === 'running') return <Badge color="blue">Upgrading to {u.targetVersion}</Badge>;
  if (u.status === 'succeeded') {
    return <span className="text-xs text-fg-muted">Upgraded to {u.targetVersion}{u.finishedAt && <> <RelativeTime value={u.finishedAt} /></>}</span>;
  }
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span><Badge color="red">Upgrade failed</Badge></span>
      <span className="block max-w-[18rem] whitespace-normal text-xs text-fg-muted">
        {runnerUpgradeErrorCopy(u.errorCode)?.title ?? 'The upgrade failed.'}
      </span>
    </span>
  );
}

export default function RunnerFleetPage() {
  const { accessDenied, isReady, user } = useAuthGuard();
  const [filter, setFilter] = useState<FilterId>('all');
  const [offset, setOffset] = useState(0);

  const fleet = useFetch(async (signal) => {
    if (!isReady || !user) return null;
    const r = await api.listRunnerFleet({ ...FILTERS[filter].query, limit: PAGE_SIZE, offset }, { signal });
    if (!r.success || !r.data) throw new Error(r.message || 'Failed to load the runner fleet');
    return r.data;
  }, [isReady, user?.id, filter, offset], { keepPreviousData: true });

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  const data = fleet.data;
  const rows = data?.runners ?? [];
  const s = data?.summary;

  const columns: Column<RunnerFleetRowDto>[] = [
    {
      id: 'connector',
      header: 'Connector',
      render: (r) => (
        <div>
          <div className="font-medium text-sm text-fg">{r.label}</div>
          {r.awsHomeRegion && <div className="text-xs text-fg-muted">{r.awsHomeRegion}</div>}
        </div>
      ),
    },
    {
      id: 'org',
      header: 'Organization',
      render: (r) => <Link href={adminOrgHref(r.orgId)} className="action-link">{r.orgName ?? r.orgId}</Link>,
    },
    { id: 'version', header: 'Version', render: (r) => <RunnerVersionCell version={r.version} latestVersion={r.latestVersion} updateAvailable={r.outdated} /> },
    {
      id: 'health',
      header: 'Health',
      render: (r) => { const b = runnerBadge(r); return <Badge color={b.color}>{b.label}</Badge>; },
    },
    { id: 'upgrade', header: 'Latest upgrade', render: (r) => <UpgradeCell u={r.upgrade} /> },
    {
      id: 'lastDelivery',
      header: 'Last delivery',
      headerClassName: WIDE_ONLY,
      cellClassName: `${WIDE_ONLY} text-sm text-fg-muted`,
      render: (r) => <RelativeTime value={r.lastDeliveryAt} fallback="Never" />,
    },
  ];

  return (
    <DashboardLayout
      title="Runner fleet"
      subtitle="Every organization's account connectors — version, health and upgrades"
      breadcrumbs={[{ label: 'Platform settings', href: '/dashboard/admin/settings' }, { label: 'Runner fleet' }]}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5" data-testid="runner-fleet-summary">
          <StatCard label="Connectors" value={s ? s.total : null} />
          <StatCard label="Outdated" value={s ? s.outdated : null} />
          <StatCard label="Upgrading" value={s ? s.upgrading : null} />
          <StatCard label="Upgrade failed" value={s ? s.failedUpgrades : null} />
          <StatCard label="Unreachable" value={s ? s.unreachable : null} />
        </div>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Server className="w-5 h-5 text-fg-muted" />
              <h3 className="text-base font-semibold text-fg">Connectors</h3>
            </div>
            <FilterSelect aria-label="Filter connectors" value={filter} onChange={(e) => { setFilter(e.target.value as FilterId); setOffset(0); }}>
              {Object.entries(FILTERS).map(([id, f]) => <option key={id} value={id}>{f.label}</option>)}
            </FilterSelect>
          </div>
          {fleet.error && <RetryError message={formatError(fleet.error, 'Could not load the runner fleet')} onRetry={fleet.refetch} />}
          {!fleet.error && (
            <DataTable
              data={rows}
              columns={columns}
              isLoading={fleet.loading && !data}
              animated={false}
              getRowKey={(r) => r.id}
              emptyState={{ icon: Server, title: 'No connectors', description: 'No connector matches this filter.' }}
            />
          )}
          {data && (data.offset > 0 || data.offset + rows.length < data.total) && (
            <div className="flex items-center justify-end gap-2 mt-3 text-sm">
              <span className="text-fg-muted">{data.offset + 1}–{data.offset + rows.length} of {data.total}</span>
              <Button type="button" size="xs" variant="secondary" disabled={data.offset === 0} onClick={() => setOffset(Math.max(0, data.offset - PAGE_SIZE))}>Previous</Button>
              <Button type="button" size="xs" variant="secondary" disabled={data.offset + rows.length >= data.total} onClick={() => setOffset(data.offset + PAGE_SIZE)}>Next</Button>
            </div>
          )}
        </Card>
      </div>
    </DashboardLayout>
  );
}
