// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Server } from 'lucide-react';
import {
  RUNNER_UPGRADE_UI_POLL_MS, type BulkRunnerUpgradeDto, type InheritedPipelineRunnerDto, type QueuedRunnerUpgradeDto, type RunnerUpgradeDto,
} from '@pipeline-builder/api-core/pipeline-runners';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { useRecheckWhileEnabling } from '@/components/pipeline/EnableDeploysInAws';
import { RevokeConfirmField, RunnerSigningKeyCard, isKeyWrite, keyWriteSpec, revokeConfirmProblem } from '@/components/settings/RunnerSigningKeyCard';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Checkbox } from '@/components/ui/Checkbox';
import type { Column } from '@/components/ui/DataTable';
import { DataTable } from '@/components/ui/DataTable';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { ResourceList } from '@/components/ui/ResourceList';
import { SectionCard } from '@/components/ui/SectionCard';
import { SegmentedFilter } from '@/components/ui/SegmentedFilter';
import { StatCard } from '@/components/ui/StatCard';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import { usePolling } from '@/hooks/usePolling';
import api from '@/lib/api';
import type { PipelineRunner, PipelineRunnersDto, PipelineRunnerTestResult } from '@/lib/api/domains/pipelines';
import { ApiError } from '@/lib/api/errors';
import {
  CONNECTOR_FILTERS, RUNNER_ERROR_COPY, RUNNERS_UNAVAILABLE_COPY, connectorMatchesFilter, connectorSecondary, connectorStatus, isLiveRunner,
  isUpgradeInFlight, runnerErrorCopy, runnerUpgradeControl, upgradeAllCandidates, type ConnectorFilter,
} from '@/lib/pipeline-runners';
import { OwnConnectorDetails, SharedConnectorDetails } from './ConnectorDetails';
import { deploysEnabled, pendingWidens, writeErrorMessage, writeSpec, type PendingWrite } from './connector-writes';
import { InstallInstructions } from './InstallInstructions';
import { RunnerUpgradeAction, RunnerUpgradeDetails } from './RunnerUpgradeAction';
import { RunnerVersionCell } from './RunnerVersionCell';
import { useResetOnChange } from '@/hooks/useResetOnChange';

/** One table row: an own connector, or a parent's shared one ("Managed by" it). */
type Row = PipelineRunner & { managedBy: string | null; fromOrgId?: string; fromOrgName?: string };

/** Refusals after which the list itself is stale (the connector changed under the page). */
const REFETCH_ON: ReadonlySet<string> = new Set(['RUNNER_UP_TO_DATE', 'RUNNER_UPGRADE_UNSUPPORTED', 'RUNNER_UPGRADE_TOO_NEW', 'RUNNER_UPGRADE_TARGET_UNKNOWN']);

/** Narrow columns a phone drops (the table still scrolls sideways for the rest). */
const WIDE_ONLY = 'hidden md:table-cell';

/** The id a connector's row is scrolled to by `?connector=<id>`. */
function connectorAnchor(id: string): string {
  return `connector-${id}`;
}

/**
 * The connector `?connector=` names: by id, else by name (ignoring case; a live
 * one first — names are unique among an org's live connectors). Pipeline-page
 * errors know a connector only by its name.
 */
function findConnector<R extends PipelineRunner>(rows: readonly R[], ref: string): R | undefined {
  const byId = rows.find((r) => r.id === ref);
  if (byId) return byId;
  const named = rows.filter((r) => r.label.toLowerCase() === ref.toLowerCase());
  return named.find(isLiveRunner) ?? named[0];
}

/** One connector Upgrade all could not start, and why. */
interface UpgradeAllFailure { runnerId: string; label: string; message: string }

/** A refused connector's sentence: the code's copy when it has one, else the server's message. */
function bulkFailureMessage(r: { code: string; message: string; details?: Record<string, unknown> }): string {
  if (!Object.hasOwn(RUNNER_ERROR_COPY, r.code)) return r.message;
  const c = runnerErrorCopy(r.code, r.details?.reason);
  return `${c.title} ${c.body}`;
}

/**
 * Account connectors: THE place a connector is viewed and managed. The org's
 * own connectors and a parent's shared ones ("Managed by" their owner) in one
 * table, ranked by one status (worst first), filtered, each row opening its
 * details — who and where it is, Test, Make / Clear default, Rename, Revoke,
 * team sharing, its callouts and its upgrade — plus Upgrade all, the install
 * instructions and Connector settings (the org's signing key).
 *
 * Every write is step-up gated and MFA-grade server-side, and goes through ONE
 * pending write and ONE `StepUpModal` (connector, key and upgrade writes
 * alike), so a write in flight locks every other. The dialog states the
 * consequence and is the confirmation — revoking included; revoking the KEY
 * also needs its id's last characters typed, and turning team sharing ON needs
 * an explicit tick. While a connector's upgrade is in flight its own changes
 * are locked, with the reason. A single-factor session's 401 `MFA_REQUIRED` is
 * left to the shell's dialog. Upgrades are followed every
 * {@link RUNNER_UPGRADE_UI_POLL_MS} until they end.
 */
export function RunnersDashboard({ readOnly, parentOrgName, focusId }: {
  readOnly: boolean;
  /** The parent's name, for a team's signing key "Inherit from …". */
  parentOrgName?: string;
  /** `?connector=<id>`: the connector to open and scroll to. */
  focusId?: string | null;
}) {
  const toast = useToast();
  // The list is the ACTIVE org's, and the page stays mounted across an org
  // switch: re-read it then, and drop what was held for the previous org.
  const orgId = useAuth().user?.organizationId;
  const read = useFetch(async (signal): Promise<PipelineRunnersDto | null> => (await api.getPipelineRunners({ signal })).data ?? null, [orgId]);
  // Upgrades newer than the list's (from the POSTs and the polls), until the list catches up.
  const [latest, setLatest] = useState<Record<string, RunnerUpgradeDto>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [widenAck, setWidenAck] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [results, setResults] = useState<Record<string, PipelineRunnerTestResult>>({});
  // Connectors "Enable deploys in AWS" was opened for: re-read until each reports deploy:1.
  const [enabling, setEnabling] = useState<ReadonlySet<string>>(() => new Set());
  const [installOpen, setInstallOpen] = useState<boolean | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<boolean | null>(null);
  const [filter, setFilter] = useState<ConnectorFilter>('all');
  const [showRevoked, setShowRevoked] = useState(false);
  const [upgradeAllFailures, setUpgradeAllFailures] = useState<UpgradeAllFailure[]>([]);
  const [handledFocus, setHandledFocus] = useState<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  useResetOnChange(orgId, () => {
    setLatest({});
    setExpanded(new Set());
    setPending(null);
    setRenaming(null);
    setResults({});
    setEnabling(new Set());
    setUpgradeAllFailures([]);
    setHandledFocus(null);
  });

  const dto = read.data;
  const own: PipelineRunner[] = (dto?.own ?? []).map((r) => ({ ...r, upgrade: latest[r.id] ?? r.upgrade }));
  const inherited: InheritedPipelineRunnerDto[] = dto?.inherited ?? [];
  const now = Date.now();
  const following = own.filter((r) => isUpgradeInFlight(r.upgrade));
  const waitingForDeploys = own.some((r) => enabling.has(r.id) && !deploysEnabled(r));
  const recheck = useRecheckWhileEnabling(waitingForDeploys, read.refetch);

  const all: Row[] = [
    ...own.map((r) => ({ ...r, managedBy: null })),
    ...inherited.map((r) => ({ ...r, managedBy: r.fromOrgName })),
  ];

  // `?connector=<id>`: open its row (showing it whatever the filter), then scroll to it once rendered.
  if (focusId && dto && handledFocus !== focusId) {
    setHandledFocus(focusId);
    const target = findConnector(all, focusId);
    if (target) {
      setExpanded((prev) => new Set(prev).add(target.id));
      setFilter('all');
      if (!isLiveRunner(target)) setShowRevoked(true);
      setScrollTarget(target.id);
    }
  }
  useEffect(() => {
    if (!scrollTarget) return;
    const el = document.getElementById(connectorAnchor(scrollTarget));
    el?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    el?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [scrollTarget]);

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

  /** Follow a just-requested upgrade (until the list catches up). */
  const follow = (runnerId: string, u: QueuedRunnerUpgradeDto) => {
    const { reused: _reused, ...upgrade } = u;
    setLatest((prev) => ({ ...prev, [runnerId]: upgrade }));
  };

  // THE write coordinator: every write on this page — configuration, the signing
  // key, an upgrade, Upgrade all — runs here, one at a time.
  const inFlight = useRef<PendingWrite | null>(null);
  const write = useMutation({
    fn: async (p: PendingWrite, stepUpToken: string) => {
      inFlight.current = p;
      const res = await writeSpec(p, parentOrgName).send(stepUpToken);
      if (!res.success || ((p.kind === 'upgrade' || p.kind === 'upgradeAll') && !res.data)) {
        throw new Error(res.message || (isKeyWrite(p) ? 'The signing key change was refused' : 'The connector change was refused'));
      }
      return res.data;
    },
    scopeKey: orgId,
    formatError: (e) => writeErrorMessage(e, inFlight.current),
    onSuccess: (data, p) => {
      if (isKeyWrite(p)) {
        toast.success(keyWriteSpec(p).toast(p, parentOrgName));
        void read.refetch();
        return;
      }
      switch (p.kind) {
        case 'upgrade': {
          const u = data as QueuedRunnerUpgradeDto;
          follow(p.runner.id, u);
          toast.success(u.reused ? `${p.runner.label} is already upgrading` : `Upgrading ${p.runner.label} to ${u.targetVersion}`);
          return;
        }
        case 'upgradeAll': {
          const labels = new Map(p.runners.map((r) => [r.id, r.label]));
          const failures: UpgradeAllFailure[] = [];
          let started = 0;
          let stale = false;
          for (const r of (data as BulkRunnerUpgradeDto).results) {
            if (r.ok) {
              follow(r.runnerId, r.upgrade);
              started += 1;
            } else {
              failures.push({ runnerId: r.runnerId, label: labels.get(r.runnerId) ?? r.runnerId, message: bulkFailureMessage(r) });
              if (REFETCH_ON.has(r.code)) stale = true;
            }
          }
          setUpgradeAllFailures(failures);
          if (started > 0) toast.success(`Upgrading ${started} ${started === 1 ? 'connector' : 'connectors'}`);
          if (failures.length > 0) toast.error(`${failures.length} ${failures.length === 1 ? 'connector' : 'connectors'} could not start upgrading`);
          if (stale) void read.refetch();
          return;
        }
        case 'update':
          toast.success(p.body.label !== undefined
            ? `Connector renamed to ${p.body.label}`
            : p.body.shareDeploysWithTeams !== undefined
              ? (p.body.shareDeploysWithTeams ? `Teams may now deploy through ${p.runner.label}` : `Teams can no longer deploy through ${p.runner.label}`)
              : p.body.shareWithTeams ? `${p.runner.label} is now shared with teams` : `${p.runner.label} is no longer shared with teams`);
          // Only a saved rename closes the rename form: a sharing change leaves the name being typed.
          if (p.body.label !== undefined) setRenaming(null);
          break;
        case 'test': {
          const result = data as PipelineRunnerTestResult | undefined;
          if (result) {
            setResults((r) => ({ ...r, [p.runner.id]: result }));
            if (result.ok) toast.success(`${p.runner.label} answered`);
          }
          break;
        }
        case 'revoke':
          toast.success(`${p.runner.label} revoked`);
          break;
        case 'makeDefault':
          toast.success(`${p.runner.label} is now the default connector`);
          break;
        case 'clearDefault':
          toast.success('The default connector was cleared');
          break;
        case 'confirmAccount':
          break;
      }
      void read.refetch();
    },
    onError: (e, _message, p) => {
      if ((p.kind === 'upgrade') && e instanceof ApiError && e.code && REFETCH_ON.has(e.code)) void read.refetch();
    },
    onStepUpResumed: () => { void read.refetch(); },
  });

  const unavailableReason = (reason: unknown): keyof typeof RUNNERS_UNAVAILABLE_COPY =>
    (typeof reason === 'string' && Object.hasOwn(RUNNERS_UNAVAILABLE_COPY, reason) ? reason as keyof typeof RUNNERS_UNAVAILABLE_COPY : 'paused');
  const unavailable = dto
    ? (dto.available ? null : unavailableReason(dto.unavailableReason))
    : (read.error instanceof ApiError && read.error.code === 'RUNNERS_UNAVAILABLE' ? unavailableReason(read.error.details?.reason) : null);
  if (unavailable) {
    const c = RUNNERS_UNAVAILABLE_COPY[unavailable];
    return <div data-testid="runners-unavailable"><Callout variant="warning" title={c.title}>{c.body}</Callout></div>;
  }

  const locked = readOnly || write.pending;
  const openPending = (p: PendingWrite) => { write.reset(); setWidenAck(false); setPending(p); };
  const live = all.filter(isLiveRunner);
  const liveOwn = own.filter(isLiveRunner);
  const hasRevoked = all.some((r) => !isLiveRunner(r));
  const hasShared = inherited.some(isLiveRunner);
  const rows = all.filter((r) => connectorMatchesFilter(r, filter, showRevoked));
  const controlOf = (r: Row) => runnerUpgradeControl(r, now);
  const candidates = upgradeAllCandidates(own, now);
  const unhealthy = live.filter((r) => r.status === 'active' && r.health === 'unreachable');
  // Open by default only once the list says there is no connector of its own (not while it loads).
  const showInstall = installOpen ?? (!!dto && liveOwn.length === 0);
  const showSettings = settingsOpen ?? !!dto?.signingKey?.unreadable;
  const focusMissing = !!focusId && !!dto && !findConnector(all, focusId);
  const summary = {
    total: live.length,
    attention: live.filter((r) => connectorStatus(r).needsAttention).length,
    updateAvailable: live.filter((r) => r.updateAvailable).length,
    upgrading: liveOwn.filter((r) => isUpgradeInFlight(r.upgrade)).length,
  };
  const widening = !!pending && pendingWidens(pending);
  const spec = pending ? writeSpec(pending, parentOrgName) : null;
  const takenLabels = (id: string) => own.filter((r) => r.id !== id && isLiveRunner(r)).map((r) => r.label);

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: 'Name',
      render: (r) => (
        <div className="min-w-0 scroll-mt-24" id={connectorAnchor(r.id)}>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium text-sm text-fg hover:underline text-left"
              aria-expanded={expanded.has(r.id)}
              onClick={() => toggle(r.id)}
            >
              {expanded.has(r.id) ? <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" /> : <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />}
              <span data-testid={`runner-name-${r.id}`}>{r.label}</span>
            </button>
            {r.isDefault && <Badge color="green">Default</Badge>}
          </div>
          <div className="text-xs text-fg-muted">{r.managedBy ? `Managed by ${r.managedBy}` : (connectorSecondary(r) ?? 'Account not reported yet')}</div>
        </div>
      ),
      sortValue: (r) => r.label.toLowerCase(),
    },
    { id: 'version', header: 'Version', render: (r) => <RunnerVersionCell version={r.version} latestVersion={r.latestVersion} updateAvailable={r.updateAvailable} /> },
    {
      id: 'status',
      header: 'Status',
      render: (r) => { const s = connectorStatus(r); return <span data-testid={`connector-status-${r.id}`}><Badge color={s.color}>{s.label}</Badge></span>; },
      sortValue: (r) => connectorStatus(r).rank,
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
            locked={write.pending}
            expanded={expanded.has(r.id)}
            onToggle={() => toggle(r.id)}
            onUpgrade={() => openPending({ kind: 'upgrade', runner: r })}
          />
        )),
    },
  ];

  const filterOptions = CONNECTOR_FILTERS.filter((f) => f.value !== 'shared' || hasShared);

  return (
    <div className="space-y-4">
      {unhealthy.length > 0 && (
        <Callout variant="danger" title={unhealthy.length === 1 ? 'A connector is not answering' : `${unhealthy.length} connectors are not answering`}>
          <p data-testid="runners-unhealthy-banner">
            {unhealthy.map((r) => r.label).join(', ')}: pipelines that run through {unhealthy.length === 1 ? 'it' : 'them'} cannot be
            started or stopped until {unhealthy.length === 1 ? 'it answers' : 'they answer'} again. Test {unhealthy.length === 1 ? 'it' : 'each'} in its details below once fixed.
          </p>
        </Callout>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="runner-summary">
        <StatCard label="Connectors" value={dto ? summary.total : null} />
        <StatCard label="Needs attention" value={dto ? summary.attention : null} />
        <StatCard label="Update available" value={dto ? summary.updateAvailable : null} />
        <StatCard label="Upgrading" value={dto ? summary.upgrading : null} />
      </div>

      {focusMissing && (
        <div data-testid="connector-not-found">
          <Callout variant="warning" title="That connector is not here">
            The link names a connector this organization does not have. It may belong to another organization: switch to it and open the link again.
          </Callout>
        </div>
      )}

      {write.error && <ErrorAlert message={write.error} onDismiss={write.reset} />}

      {upgradeAllFailures.length > 0 && (
        <div data-testid="upgrade-all-failures">
          <Callout
            variant="warning"
            title={upgradeAllFailures.length === 1 ? 'A connector could not start upgrading' : `${upgradeAllFailures.length} connectors could not start upgrading`}
            onDismiss={() => setUpgradeAllFailures([])}
          >
            <ul className="list-disc pl-5 space-y-1">
              {upgradeAllFailures.map((f) => <li key={f.runnerId}><strong>{f.label}</strong>: {f.message}</li>)}
            </ul>
          </Callout>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedFilter options={filterOptions} value={filter} onChange={setFilter} ariaLabel="Show connectors" />
          {hasRevoked && (
            <label className="flex items-center gap-2 text-sm text-fg-muted cursor-pointer">
              <Checkbox checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} />
              Show revoked
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {candidates.length >= 2 && (
            <Button type="button" size="sm" readOnly={readOnly} disabled={write.pending}
              onClick={() => openPending({ kind: 'upgradeAll', runners: candidates })}>
              Upgrade all ({candidates.length})
            </Button>
          )}
          <Button type="button" size="sm" variant="secondary" aria-expanded={showInstall} aria-controls={showInstall ? 'connector-install' : undefined} onClick={() => setInstallOpen(!showInstall)}>
            Install a connector
          </Button>
          {dto?.signingKey && (
            <Button type="button" size="sm" variant="secondary" aria-expanded={showSettings} aria-controls={showSettings ? 'connector-settings' : undefined} onClick={() => setSettingsOpen(!showSettings)}>
              Connector settings
            </Button>
          )}
        </div>
      </div>

      {showInstall && dto && (
        <div id="connector-install">
          <SectionCard icon={Server} title="Install a connector" description="One connector in each AWS account your pipelines deploy to.">
            <InstallInstructions egressIps={dto.platformEgressIps ?? null} />
          </SectionCard>
        </div>
      )}

      {showSettings && dto?.signingKey && (
        <div id="connector-settings">
          <SectionCard
            icon={Server}
            title="Connector settings"
            description="The key every connector of this organization verifies the platform's requests with. It applies to all of them."
          >
            <RunnerSigningKeyCard
              signingKey={dto.signingKey}
              readOnly={readOnly}
              locked={locked}
              hasRunners={liveOwn.length > 0}
              parentOrgName={parentOrgName}
              onWrite={openPending}
              onRefetch={read.refetch}
            />
          </SectionCard>
        </div>
      )}

      <ResourceList<Row>
        loading={read.loading && !dto}
        error={read.error && !dto ? read.error : null}
        onRefresh={read.refetch}
        isEmpty={!!dto && rows.length === 0 && live.length === 0 && !(showRevoked && hasRevoked)}
        errorTitle="Could not load the account connectors"
        emptyState={{
          icon: Server,
          title: 'No account connectors',
          description: inherited.length > 0
            ? 'This team runs its pipelines through the connectors shared with it, or install its own with the instructions above.'
            : 'Pipelines cannot run until a connector is installed in their AWS account: the install instructions are above.',
        }}
      >
        <DataTable
          data={rows}
          columns={columns}
          isLoading={read.loading && !dto}
          animated={false}
          getRowKey={(r) => r.id}
          defaultSortColumn="status"
          rowClassName={(r) => (isLiveRunner(r) ? undefined : 'opacity-60')}
          renderExpanded={(r) => {
            if (expanded.has(r.id)) {
              if (r.managedBy) {
                return (
                  <SharedConnectorDetails
                    runner={r as InheritedPipelineRunnerDto}
                    defaultExplicit={!!dto?.defaultExplicit}
                    readOnly={readOnly}
                    locked={locked}
                    onWrite={openPending}
                  />
                );
              }
              return (
                <OwnConnectorDetails
                  runner={r}
                  control={controlOf(r)}
                  readOnly={readOnly}
                  locked={locked}
                  saving={write.pending}
                  testResult={results[r.id]}
                  renameLabel={renaming?.id === r.id ? renaming.label : null}
                  onRenameLabel={(label) => setRenaming(label === null ? null : { id: r.id, label })}
                  takenLabels={takenLabels(r.id)}
                  defaultExplicit={!!dto?.defaultExplicit}
                  enabling={enabling.has(r.id) && !deploysEnabled(r)}
                  recheck={recheck}
                  onEnableOpened={() => setEnabling((prev) => new Set(prev).add(r.id))}
                  onWrite={openPending}
                />
              );
            }
            if (r.managedBy) return null;
            const control = controlOf(r);
            return control.kind === 'progress' ? <RunnerUpgradeDetails runner={r} control={control} /> : null;
          }}
          emptyState={{
            icon: Server,
            title: 'No connectors match this filter',
            description: <Button type="button" size="sm" variant="secondary" onClick={() => setFilter('all')}>Show all connectors</Button>,
          }}
        />
      </ResourceList>

      {pending && spec && (
        <StepUpModal
          title={spec.title}
          action={spec.action}
          details={(
            <div className="space-y-3">
              {spec.details}
              {pending.kind === 'key-revoke' && (
                <RevokeConfirmField write={pending} onChange={(confirm) => setPending({ ...pending, confirm })} />
              )}
              {widening && pending.kind === 'update' && (
                <>
                  <Callout variant="warning" title="This widens who may use this connector">
                    {pending.body.shareDeploysWithTeams
                      ? <p><strong>Every team</strong> it is shared with will be able to deploy pipelines into this AWS account through {pending.runner.label}. What a deploy may create is limited by the account&apos;s CDK bootstrap execution policy.</p>
                      : <p><strong>Every team</strong> under this organization will be able to Re-run and Stop its pipelines in this AWS account through {pending.runner.label}.</p>}
                  </Callout>
                  <label className="flex items-start gap-2 text-sm cursor-pointer">
                    <Checkbox checked={widenAck} onChange={(e) => setWidenAck(e.target.checked)} />
                    <span>{pending.body.shareDeploysWithTeams ? 'I understand, and want to let every team deploy through this connector.' : 'I understand, and want to share this connector with every team.'}</span>
                  </label>
                </>
              )}
            </div>
          )}
          confirmDisabledReason={widening && !widenAck ? 'Acknowledge the warning first.' : (isKeyWrite(pending) ? revokeConfirmProblem(pending) : null)}
          onConfirmed={async (stepUpToken) => {
            if (pending.kind === 'upgradeAll') setUpgradeAllFailures([]);
            await write.run(pending, stepUpToken);
          }}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}
