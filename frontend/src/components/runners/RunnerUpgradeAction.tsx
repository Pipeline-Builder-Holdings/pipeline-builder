// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { LoadingSpinner } from '@/components/ui/Loading';
import type { PipelineRunner } from '@/lib/api/domains/pipelines';
import { formatDateTime } from '@/lib/format';
import { RUNNER_UPGRADE_STAGE_LABEL, runnerUpgradeErrorCopy, type RunnerUpgradeControl } from '@/lib/pipeline-runners';
import { RunnerUpgradeProgress, RunnerUpgradeSteps } from './RunnerUpgradeProgress';
import { RunnerUpgradeInstructions } from './RunnerUpgradeInstructions';

/** A compact toggle that opens the connector's detail row (instructions, or why it failed). */
function DetailsToggle({ expanded, onToggle, children, srName }: { expanded: boolean; onToggle: () => void; children: ReactNode; srName: string }) {
  return (
    <Button type="button" size="xs" variant="ghost" aria-expanded={expanded} onClick={onToggle}>
      {children}<span className="sr-only">{srName}</span>
    </Button>
  );
}

/**
 * The Action cell of an own connector on Account connectors, by its
 * {@link RunnerUpgradeControl}: a progress chip while an upgrade runs (its
 * steps open in the row below), the Upgrade button, "available from" while
 * the release is too new, a "How to upgrade" toggle for the manual command,
 * and a failed upgrade's badge with Try again (only when clicking again can
 * work) and a Details toggle. Up to date: nothing (the version cell says so).
 */
export function RunnerUpgradeAction({ runner, control, readOnly, locked, expanded, onToggle, onUpgrade }: {
  runner: PipelineRunner;
  control: RunnerUpgradeControl;
  readOnly: boolean;
  /** A write is in flight. */
  locked: boolean;
  /** Its detail row is open. */
  expanded: boolean;
  onToggle: () => void;
  onUpgrade: () => void;
}) {
  const target = runner.latestVersion ?? '';
  if (control.kind === 'progress') {
    const u = control.upgrade;
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-fg" data-live-progress>
        <LoadingSpinner size="sm" label={null} />
        Upgrading to <span className="font-mono">{u.targetVersion}</span>
        <span className="text-fg-muted">· {u.status === 'requested' ? 'Starting' : RUNNER_UPGRADE_STAGE_LABEL[u.stage ?? 'starting']}</span>
      </span>
    );
  }
  if (control.kind === 'none' || control.kind === 'up-to-date') return null;

  const failure = control.failure;
  const failed = failure && (
    <>
      <Badge color="red">Upgrade failed</Badge>
      <DetailsToggle expanded={expanded} onToggle={onToggle} srName={` of the failed upgrade of ${runner.label}`}>Details</DetailsToggle>
    </>
  );
  const howTo = !failure && runner.upgradeInstructions && (
    <DetailsToggle expanded={expanded} onToggle={onToggle} srName={` ${runner.label}`}>How to upgrade</DetailsToggle>
  );

  let main: ReactNode = null;
  switch (control.kind) {
    case 'upgrade':
      main = (
        <Button type="button" size="xs" variant={failure ? 'secondary' : 'primary'} readOnly={readOnly} disabled={locked} onClick={onUpgrade}>
          {failure
            ? <>Try again<span className="sr-only">{` — upgrade ${runner.label} to ${target}`}</span></>
            : <>Upgrade<span className="sr-only"> {runner.label} to {target}</span></>}
        </Button>
      );
      break;
    case 'available-from':
      main = <span className="text-xs text-fg-muted">One-click upgrade available from {formatDateTime(control.at)}</span>;
      break;
    case 'blocked':
      main = <span className="block max-w-[16rem] whitespace-normal text-xs text-fg-muted">{control.reason}</span>;
      break;
    case 'instructions':
      break;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {failed}
      {main}
      {howTo}
    </span>
  );
}

/**
 * The detail row under a connector: the upgrade's steps while it runs, why
 * the last upgrade failed (with the setup-account command when someone must
 * act in AWS), or the manual command. Null when there is nothing to show.
 */
export function RunnerUpgradeDetails({ runner, control }: { runner: PipelineRunner; control: RunnerUpgradeControl }) {
  if (control.kind === 'progress') return <RunnerUpgradeProgress runnerId={runner.id} label={runner.label} upgrade={control.upgrade} />;
  if (control.kind === 'none' || control.kind === 'up-to-date') return null;
  const failure = control.failure;
  const copy = failure ? runnerUpgradeErrorCopy(failure.errorCode) : null;
  if (failure) {
    return (
      <div className="space-y-3 py-1" data-testid={`runner-upgrade-failure-${runner.id}`}>
        <Callout variant="danger" title={copy?.title ?? 'The upgrade failed.'}>
          <p>{copy?.body ?? 'It gave no reason.'}</p>
          {failure.finishedAt && <p className="mt-1 text-xs">Upgrade to {failure.targetVersion}, ended {formatDateTime(failure.finishedAt)}.</p>}
        </Callout>
        <RunnerUpgradeSteps upgrade={failure} />
        {(copy?.needsOperator || control.kind === 'instructions') && runner.upgradeInstructions && (
          <RunnerUpgradeInstructions runnerId={runner.id} instructions={runner.upgradeInstructions} />
        )}
      </div>
    );
  }
  return runner.upgradeInstructions ? <RunnerUpgradeInstructions runnerId={runner.id} instructions={runner.upgradeInstructions} /> : null;
}
