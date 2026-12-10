// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { RUNNER_LABEL_MAX_LENGTH, type InheritedPipelineRunnerDto } from '@pipeline-builder/api-core/pipeline-runners';
import { EnableDeploysInAws } from '@/components/pipeline/EnableDeploysInAws';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { CopyableId } from '@/components/ui/CopyableId';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { ToggleRow } from '@/components/ui/SettingRow';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import type { PipelineRunner, PipelineRunnerTestResult } from '@/lib/api/domains/pipelines';
import { formatError } from '@/lib/constants';
import {
  connectorSecondary, isUpgradeInFlight, runnerLabelProblem, runnerTestFailureCopy, type RunnerUpgradeControl,
} from '@/lib/pipeline-runners';
import { connectorMove, deploysEnabled, pipelinesCount, type PendingWrite } from './connector-writes';
import { RunnerUpgradeDetails } from './RunnerUpgradeAction';

/** Version · regions · last delivery, and "Deploys enabled" when its stack deploys. */
function RunnerMeta({ runner }: { runner: PipelineRunner }) {
  return (
    <div className="text-xs text-fg-muted mt-0.5 space-x-1" data-testid={`runner-meta-${runner.id}`}>
      <span>{runner.version ? `Version ${runner.version}` : 'Version unknown'}</span>
      <span>·</span>
      <span>{runner.regions.length > 0 ? `Regions ${runner.regions.join(', ')}` : 'No regions reported'}</span>
      <span>·</span>
      <span>
        Last delivery{' '}
        {runner.lastDeliveryAt ? <RelativeTime value={runner.lastDeliveryAt} /> : 'never'}
      </span>
      {runner.status !== 'revoked' && deploysEnabled(runner) && <Badge color="blue">Deploys enabled</Badge>}
    </div>
  );
}

/** "Used by 12 pipelines", and (opened) the list of them, read a page at a time. */
function RunnerPipelines({ runner }: { runner: PipelineRunner }) {
  const [open, setOpen] = useState(false);
  const list = useFetch(
    async (signal) => (await api.getRunnerPipelines(runner.id, { limit: 50 }, { signal })).data ?? null,
    [runner.id],
    { enabled: open },
  );
  if (runner.pipelineCount <= 0) {
    return <p className="text-xs text-fg-muted mt-1" data-testid={`runner-pipelines-${runner.id}`}>No pipelines linked yet</p>;
  }
  return (
    <div className="text-xs mt-1" data-testid={`runner-pipelines-${runner.id}`}>
      <button type="button" className="action-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        Used by {pipelinesCount(runner.pipelineCount)}
      </button>
      {open && (
        <div className="mt-1" data-testid={`runner-pipelines-list-${runner.id}`}>
          {list.error && <RetryError message={formatError(list.error, 'Could not load the pipelines')} onRetry={list.refetch} />}
          {list.data && (
            <ul className="list-disc pl-5 space-y-0.5">
              {list.data.pipelines.map((pl) => (
                <li key={pl.id}><Link href={`/dashboard/pipelines/${encodeURIComponent(pl.id)}`} className="action-link">{pl.name || pl.id}</Link></li>
              ))}
              {list.data.pagination.hasMore && <li className="text-fg-muted">and {list.data.pagination.total - list.data.pipelines.length} more</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** The connector's AWS account and home region (plain form). */
function RunnerAccount({ runner }: { runner: PipelineRunner }) {
  const secondary = connectorSecondary(runner);
  if (!secondary) return null;
  return <div className="text-xs text-fg-muted font-mono" data-testid={`runner-account-${runner.id}`}>{secondary}</div>;
}

/** The connector id: the short form, and the full id to copy. */
function RunnerId({ runner }: { runner: PipelineRunner }) {
  return (
    <div className="text-xs mt-1 flex items-center gap-2">
      <span className="text-fg-subtle font-mono" data-testid={`runner-short-id-${runner.id}`}>{runner.id.slice(0, 8)}</span>
      <CopyableId value={runner.id} size="sm" label={`Copy the connector id of ${runner.label}`} />
    </div>
  );
}

/** EventBridge reporting health (events:1): the last event delivered and the failed ones waiting. */
function RunnerReporting({ runner }: { runner: PipelineRunner }) {
  const r = runner.reporting;
  if (!r) return null;
  const lastEvent = r.lastEventAt && Number.isFinite(Date.parse(r.lastEventAt)) ? r.lastEventAt : null;
  return (
    <div className={`text-xs mt-1 ${r.failedEvents > 0 ? 'text-warning-strong' : 'text-fg-muted'}`} data-testid={`runner-reporting-${runner.id}`}>
      Reporting: {lastEvent ? <>last event <RelativeTime value={lastEvent} live /></> : 'no event yet'}{` · ${r.failedEvents} failed`}
    </div>
  );
}

/** The connector's own JWKS URL: the public keys it verifies requests with. */
function RunnerJwks({ runner }: { runner: PipelineRunner }) {
  if (!runner.jwksUrl) return null;
  return (
    <div className="text-xs mt-1" data-testid={`runner-jwks-${runner.id}`}>
      <span className="text-fg-muted">JWKS URL: </span>
      <CopyableId value={runner.jwksUrl} size="sm" label={`Copy the JWKS URL of ${runner.label}`} />
    </div>
  );
}

/** The Function URL, hidden until asked for: anyone holding it can reach the connector's endpoint. */
function RunnerFunctionUrl({ runner }: { runner: PipelineRunner }) {
  const [shown, setShown] = useState(false);
  if (!runner.functionUrl) return null;
  return (
    <div className="text-xs mt-1 flex flex-wrap items-center gap-1" data-testid={`runner-url-${runner.id}`}>
      <span className="text-fg-muted">Function URL (keep private): </span>
      {shown && <CopyableId value={runner.functionUrl} size="sm" label={`Copy the Function URL of ${runner.label}`} />}
      <Button type="button" size="xs" variant="ghost" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide' : 'Show'}<span className="sr-only">{` the Function URL of ${runner.label}`}</span>
      </Button>
    </div>
  );
}

/** An active connector that stopped answering: when it last did, and what it affects. */
function UnhealthyBanner({ runner, readOnly, locked, lockReason, onTest }: {
  runner: PipelineRunner; readOnly: boolean; locked: boolean; lockReason?: string | null; onTest?: () => void;
}) {
  if (runner.status !== 'active' || runner.health !== 'unreachable') return null;
  return (
    <div className="mt-2" data-testid={`runner-unhealthy-${runner.id}`}>
      <Callout variant="danger" title={`${runner.label} is not answering`}>
        <p>
          Last successful contact: {runner.lastDeliveryAt ? <RelativeTime value={runner.lastDeliveryAt} /> : 'never'}.
          {runner.pipelineCount > 0 ? ` ${pipelinesCount(runner.pipelineCount)} cannot run until it answers again.` : ''}
          {' '}Check the connector stack in your AWS account, then test it.
        </p>
        {onTest && (
          <Button type="button" size="xs" variant="secondary" className="mt-2" readOnly={readOnly} disabled={locked} disabledReason={lockReason} onClick={onTest}>
            Test
          </Button>
        )}
      </Callout>
    </div>
  );
}

/** Make default / Clear default — the actions a connector's default status offers (own and shared alike). */
function DefaultControls({ runner, canMake, defaultExplicit, readOnly, locked, onWrite }: {
  runner: PipelineRunner; canMake: boolean; defaultExplicit: boolean; readOnly: boolean; locked: boolean; onWrite: (p: PendingWrite) => void;
}) {
  return (
    <>
      {canMake && !runner.isDefault && (
        <Button type="button" size="xs" variant="ghost" readOnly={readOnly} disabled={locked}
          onClick={() => onWrite({ kind: 'makeDefault', runner })}>
          Make default
        </Button>
      )}
      {runner.isDefault && defaultExplicit && (
        <Button type="button" size="xs" variant="ghost" readOnly={readOnly} disabled={locked}
          onClick={() => onWrite({ kind: 'clearDefault', runner })}>
          Clear default
        </Button>
      )}
    </>
  );
}

/** Why a connector's own changes are locked: its upgrade is in flight (null when they are not). */
export function upgradeLockReason(r: Pick<PipelineRunner, 'label' | 'upgrade'>): string | null {
  return isUpgradeInFlight(r.upgrade) ? `${r.label} is upgrading: changes to it wait until the upgrade finishes.` : null;
}

function Section({ children }: { children: ReactNode }) {
  return <div className="mt-3 border-t border-default pt-3">{children}</div>;
}

/**
 * Everything about one of this org's own connectors, in its expanded row: who
 * and where it is, its controls (active or pending), its callouts and its
 * upgrade. Every write goes through `onWrite`, i.e. the page's one step-up
 * dialog; while its upgrade is in flight its own changes are locked.
 */
export function OwnConnectorDetails({
  runner, control, readOnly, locked, saving, testResult: result, renameLabel, onRenameLabel, takenLabels, defaultExplicit, enabling, recheck, onEnableOpened, onWrite,
}: {
  runner: PipelineRunner;
  control: RunnerUpgradeControl;
  /** The org's default was set by an admin (an implicit one — the only connector — can't be cleared). */
  defaultExplicit: boolean;
  /** The labels of the org's OTHER non-revoked connectors (a rename must not reuse one). */
  takenLabels: readonly string[];
  /** "Enable deploys in AWS" was opened for it and it has not reported deploys yet. */
  enabling: boolean;
  /** The page's re-read of the connectors while waiting: timed out, and "Check now". */
  recheck: { stopped: boolean; checkNow: () => void };
  onEnableOpened: () => void;
  readOnly: boolean;
  /** Read-only, or a write in flight. */
  locked: boolean;
  saving: boolean;
  testResult: PipelineRunnerTestResult | undefined;
  /** The rename draft, while its rename form is open. */
  renameLabel: string | null;
  /** A new draft, or `null` to close the form. */
  onRenameLabel: (label: string | null) => void;
  onWrite: (p: PendingWrite) => void;
}) {
  const active = runner.status === 'active';
  // A connector whose setup has not finished can be renamed, shared or
  // revoked, but not tested (it has never answered a ping).
  const manageable = active || runner.status === 'pending';
  const lockReason = upgradeLockReason(runner);
  // Checked as it is typed: the name rule (free text), and no other live connector's name (ignoring case).
  const renameDraft = renameLabel?.trim() ?? '';
  const renameProblem = renameLabel !== null && renameDraft && renameDraft !== runner.label ? runnerLabelProblem(renameDraft, takenLabels) : null;
  const moved = !!(runner.accountMismatchId || runner.homeRegionMismatch);
  const move = connectorMove(runner);
  return (
    <div className="py-1" data-testid={`runner-${runner.id}`}>
      <RunnerUpgradeDetails runner={runner} control={control} />

      {lockReason && (
        <div className="mt-2" data-testid={`runner-upgrade-lock-${runner.id}`}>
          <Callout variant="info">{lockReason}</Callout>
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-2 mt-1">
        <div className="min-w-0">
          <RunnerAccount runner={runner} />
          <RunnerMeta runner={runner} />
          <RunnerId runner={runner} />
          <RunnerReporting runner={runner} />
          <RunnerPipelines runner={runner} />
          <RunnerJwks runner={runner} />
          <RunnerFunctionUrl runner={runner} />
        </div>
        {manageable && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`Manage ${runner.label}`}>
            {active && (
              <Button type="button" size="xs" variant="secondary" readOnly={readOnly} disabled={locked} disabledReason={lockReason}
                onClick={() => onWrite({ kind: 'test', runner })}>
                Test
              </Button>
            )}
            <DefaultControls runner={runner} canMake={active} defaultExplicit={defaultExplicit} readOnly={readOnly} locked={locked} onWrite={onWrite} />
            <Button type="button" size="xs" variant="ghost" readOnly={readOnly} disabled={locked} disabledReason={lockReason}
              onClick={() => onRenameLabel(runner.label)}>
              Rename
            </Button>
            <Button type="button" size="xs" variant="danger-outline" readOnly={readOnly} disabled={locked} disabledReason={lockReason}
              onClick={() => onWrite({ kind: 'revoke', runner })}>
              Revoke
            </Button>
          </div>
        )}
      </div>

      {moved && runner.status !== 'revoked' && (
        <div className="mt-2" data-testid={`runner-account-changed-${runner.id}`}>
          <Callout variant="danger" title={`${runner.label}'s ${move.what} changed`}>
            <p>
              It answered from {connectorSecondary({ awsAccountId: runner.accountMismatchId ?? runner.awsAccountId, awsHomeRegion: runner.homeRegionMismatch ?? runner.awsHomeRegion })}, not {connectorSecondary(runner)}, so the platform stopped delivering to it.
              If you redeployed it there on purpose, accept the new account; otherwise revoke it.
            </p>
            {!readOnly && (
              <Button type="button" size="sm" variant="secondary" className="mt-2" disabled={locked} disabledReason={lockReason}
                onClick={() => onWrite({ kind: 'confirmAccount', runner })}>
                {`Confirm new ${move.short} ${move.value}`}
              </Button>
            )}
          </Callout>
        </div>
      )}
      <UnhealthyBanner runner={runner} readOnly={readOnly} locked={locked} lockReason={lockReason} onTest={() => onWrite({ kind: 'test', runner })} />

      {result && (
        <div className="mt-2" data-testid={`runner-test-result-${runner.id}`}>
          {result.ok
            ? <Callout variant="success">The connector answered{result.outcome ? ` (${result.outcome})` : ''}; delivery is running.</Callout>
            : <Callout variant="danger">Test failed: {runnerTestFailureCopy(result.errorCode)}</Callout>}
        </div>
      )}

      {manageable && (
        <ToggleRow
          className="mt-2"
          label="Share with teams"
          description="Teams under this organization may Re-run and Stop their pipelines through this connector. They see it, but cannot change it."
          checked={runner.shareWithTeams}
          disabled={locked || !!lockReason}
          onChange={(v) => onWrite({ kind: 'update', runner, body: { shareWithTeams: v } })}
        />
      )}

      {manageable && runner.shareWithTeams && deploysEnabled(runner) && (
        <ToggleRow
          className="mt-2"
          label="Teams may deploy through it"
          description="Teams it is shared with may also deploy their never-deployed pipelines into this AWS account through this connector. Off: only this organization deploys through it."
          checked={runner.shareDeploysWithTeams}
          disabled={locked || !!lockReason}
          onChange={(v) => onWrite({ kind: 'update', runner, body: { shareDeploysWithTeams: v } })}
        />
      )}

      {runner.enableDeploy && !readOnly && runner.status !== 'revoked' && (
        <Section>
          <p className="text-xs text-fg-muted mb-2">Deploys are off on this connector: pipelines can&apos;t be deployed through it from the dashboard yet.</p>
          <EnableDeploysInAws runnerLabel={runner.label} link={runner.enableDeploy} waiting={enabling} stopped={recheck.stopped} onCheckNow={recheck.checkNow} onOpened={onEnableOpened} />
        </Section>
      )}

      {renameLabel !== null && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          aria-label={`Rename ${runner.label}`}
          onSubmit={(e) => {
            e.preventDefault();
            const label = renameLabel.trim();
            if (!label || label === runner.label) { onRenameLabel(null); return; }
            if (renameProblem || lockReason) return;
            onWrite({ kind: 'update', runner, body: { label } });
          }}
        >
          <FormField label="Name" error={renameProblem ?? undefined}>
            <Input value={renameLabel} onChange={(e) => onRenameLabel(e.target.value)} maxLength={RUNNER_LABEL_MAX_LENGTH} />
          </FormField>
          <Button type="button" variant="ghost" size="sm" onClick={() => onRenameLabel(null)}>Cancel</Button>
          <Button type="submit" size="sm" disabled={saving || !renameLabel.trim() || !!renameProblem} disabledReason={lockReason}>Save</Button>
        </form>
      )}
    </div>
  );
}

/**
 * A parent's connector shared with this team, in its expanded row: who manages
 * it, the key it is signed with, and its only actions — Make default (when the
 * parent lets teams deploy through it) and Clear default (when it is this
 * team's explicit default).
 */
export function SharedConnectorDetails({ runner, defaultExplicit, readOnly, locked, onWrite }: {
  runner: InheritedPipelineRunnerDto;
  defaultExplicit: boolean;
  readOnly: boolean;
  locked: boolean;
  onWrite: (p: PendingWrite) => void;
}) {
  return (
    <div className="py-1" data-testid={`runner-inherited-${runner.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-fg-muted">Managed by {runner.fromOrgName}</p>
          <p className="text-xs text-fg-muted" data-testid={`runner-inherited-key-${runner.id}`}>
            Uses {runner.fromOrgName}&apos;s signing key, whatever this team&apos;s key setting.
          </p>
          <RunnerMeta runner={runner} />
          <RunnerJwks runner={runner} />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <DefaultControls runner={runner} canMake={runner.shareDeploysWithTeams} defaultExplicit={defaultExplicit} readOnly={readOnly} locked={locked} onWrite={onWrite} />
        </div>
      </div>
      <UnhealthyBanner runner={runner} readOnly={readOnly} locked={locked} />
    </div>
  );
}
