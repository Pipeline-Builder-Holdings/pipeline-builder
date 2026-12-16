// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CheckCircle2, Circle, CircleDot, XCircle, type LucideIcon } from 'lucide-react';
import type { RunnerUpgradeDto } from '@pipeline-builder/api-core/pipeline-runners';
import { RUNNER_UPGRADE_STAGE_LABEL, runnerUpgradeSteps, type UpgradeStepState } from '@/lib/pipeline-runners';

const STEP_ICON = {
  done: { Icon: CheckCircle2, className: 'text-success' },
  current: { Icon: CircleDot, className: 'text-brand' },
  pending: { Icon: Circle, className: 'text-fg-subtle' },
  failed: { Icon: XCircle, className: 'text-danger' },
} satisfies Record<UpgradeStepState, { Icon: LucideIcon; className: string }>;

/** The upgrade's stages as steps: done, current (`aria-current="step"`), pending, or where it failed. */
export function RunnerUpgradeSteps({ upgrade }: { upgrade: Pick<RunnerUpgradeDto, 'stage' | 'status'> }) {
  return (
    <ol className="space-y-1 text-sm" aria-label="Upgrade steps">
      {runnerUpgradeSteps(upgrade).map((s) => {
        const { Icon, className } = STEP_ICON[s.state];
        return (
          <li key={s.stage} className="flex items-center gap-2" aria-current={s.state === 'current' ? 'step' : undefined}>
            <Icon className={`w-4 h-4 ${className}`} aria-hidden="true" />
            <span className={s.state === 'pending' ? 'text-fg-subtle' : 'text-fg'}>{s.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * An upgrade in flight, under its connector's row: what it is doing now and
 * the stage steps. The page polls the upgrade and re-renders this.
 */
export function RunnerUpgradeProgress({ runnerId, label, upgrade }: { runnerId: string; label: string; upgrade: RunnerUpgradeDto }) {
  const stage = RUNNER_UPGRADE_STAGE_LABEL[upgrade.stage ?? 'starting'];
  return (
    <div className="space-y-2 py-1" data-testid={`runner-upgrade-progress-${runnerId}`}>
      <p className="text-sm text-fg">
        Upgrading <strong>{label}</strong>
        {upgrade.fromVersion ? <> from <span className="font-mono">{upgrade.fromVersion}</span></> : null}
        {' '}to <span className="font-mono">{upgrade.targetVersion}</span>: {upgrade.status === 'requested' ? 'waiting for the connector to start it' : stage.toLowerCase()}.
      </p>
      <RunnerUpgradeSteps upgrade={upgrade} />
      <p className="text-xs text-fg-muted">
        The upgrade runs in the connector&apos;s own AWS account. Deploys through it wait until it finishes;
        starting and stopping pipelines keeps working.
      </p>
    </div>
  );
}
