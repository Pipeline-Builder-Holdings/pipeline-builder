// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every step-up-gated write Account connectors makes, in ONE catalog: the
 * call, and the step-up dialog's title, action line and consequence. The page
 * holds one pending write and one `StepUpModal` for all of them (the dialog IS
 * the confirmation, one per action) — connector configuration, the org's
 * signing key (the Signing key card's `KEY_WRITES`), a connector's upgrade and
 * Upgrade all — so a write in flight locks every other.
 */

import type { ReactNode } from 'react';
import { DEPLOY_CAPABILITY, RUNNER_UPGRADES_PER_HOUR } from '@pipeline-builder/api-core/pipeline-runners';
import { isKeyWrite, keyWriteSpec, type KeyWrite } from '@/components/settings/RunnerSigningKeyCard';
import api from '@/lib/api';
import type { PipelineRunner, PipelineRunnerUpdate } from '@/lib/api/domains/pipelines';
import { ApiError } from '@/lib/api/errors';
import { connectorSecondary, runnerWriteErrorMessage } from '@/lib/pipeline-runners';

/** A connector write, held until the person confirms it's them. */
type RunnerWrite =
  | { kind: 'update'; runner: PipelineRunner; body: PipelineRunnerUpdate }
  | { kind: 'test'; runner: PipelineRunner }
  | { kind: 'confirmAccount'; runner: PipelineRunner }
  | { kind: 'makeDefault'; runner: PipelineRunner }
  | { kind: 'clearDefault'; runner: PipelineRunner }
  | { kind: 'revoke'; runner: PipelineRunner }
  | { kind: 'upgrade'; runner: PipelineRunner }
  | { kind: 'upgradeAll'; runners: PipelineRunner[] };

/** A connector write, or one to the org's signing key (Connector settings). */
export type PendingWrite = RunnerWrite | KeyWrite;

/** Turning sharing ON lets every team under this org run pipelines through the
 *  connector — the one write that WIDENS reach, so it needs an explicit tick. */
export function pendingWidens(p: PendingWrite): boolean {
  if (p.kind !== 'update') return false;
  return (p.body.shareWithTeams === true && !p.runner.shareWithTeams)
    || (p.body.shareDeploysWithTeams === true && !p.runner.shareDeploysWithTeams);
}

/** Whether the connector's stack was set up with --deploy (its bundle lists `deploy:1`). */
export function deploysEnabled(r: Pick<PipelineRunner, 'capabilities'>): boolean {
  return (r.capabilities ?? []).includes(DEPLOY_CAPABILITY);
}

/** "1 pipeline" / "12 pipelines". */
export function pipelinesCount(n: number): string {
  return `${n} ${n === 1 ? 'pipeline' : 'pipelines'}`;
}

/**
 * What moved when a connector answers from somewhere new: its AWS account (and
 * maybe region), or only its home region in the same account — said as such.
 */
export function connectorMove(r: Pick<PipelineRunner, 'awsAccountId' | 'accountMismatchId' | 'homeRegionMismatch'>): { what: string; short: string; value: string } {
  if (r.homeRegionMismatch && (!r.accountMismatchId || r.accountMismatchId === r.awsAccountId)) {
    return { what: 'home region', short: 'home region', value: r.homeRegionMismatch };
  }
  return { what: 'AWS account', short: 'account', value: r.accountMismatchId ?? '' };
}

/** Where a moved connector now answers from (its new account and region, else the recorded ones). */
export function connectorNewLocation(r: Pick<PipelineRunner, 'awsAccountId' | 'awsHomeRegion' | 'accountMismatchId' | 'homeRegionMismatch'>): string | null {
  return connectorSecondary({ awsAccountId: r.accountMismatchId ?? r.awsAccountId, awsHomeRegion: r.homeRegionMismatch ?? r.awsHomeRegion });
}

type WriteKind = RunnerWrite['kind'];
type WriteOf<K extends WriteKind> = Extract<RunnerWrite, { kind: K }>;
type Sent = { success: boolean; message?: string; data?: unknown };

interface WriteSpec<K extends WriteKind> {
  send: (p: WriteOf<K>, stepUpToken: string) => Promise<Sent>;
  title: (p: WriteOf<K>) => string;
  action: (p: WriteOf<K>) => string;
  details: (p: WriteOf<K>) => ReactNode;
}

/** What an upgrade does, as its dialog (one connector, or Upgrade all) says it. */
function UpgradeConsequence() {
  return (
    <>
      <p>
        The connector&apos;s own AWS account runs the upgrade: it downloads the new pipeline-manager from npm, checks its
        signature and build provenance, then updates the connector&apos;s stack and code.
      </p>
      <p>Deploys through it pause until it finishes, usually within 10 minutes. Starting and stopping pipelines keeps working.</p>
    </>
  );
}

const PENDING_WRITES: { [K in WriteKind]: WriteSpec<K> } = {
  update: {
    send: (p, stepUpToken) => api.updatePipelineRunner(p.runner.id, p.body, stepUpToken),
    title: (p) => {
      if (p.body.label !== undefined) return `Rename ${p.runner.label}?`;
      if (p.body.shareDeploysWithTeams !== undefined) {
        return p.body.shareDeploysWithTeams ? `Let teams deploy through ${p.runner.label}?` : `Stop teams deploying through ${p.runner.label}?`;
      }
      return p.body.shareWithTeams ? `Share ${p.runner.label} with teams?` : `Stop sharing ${p.runner.label} with teams?`;
    },
    action: (p) => `Update the account connector ${p.runner.label}`,
    details: (p) => {
      if (p.body.label !== undefined) return <p>The connector will be called <strong>{p.body.label}</strong> everywhere it is shown, including its pipelines&apos; Deployment cards.</p>;
      if (p.body.shareDeploysWithTeams !== undefined) {
        return p.body.shareDeploysWithTeams
          ? <p>Teams it is shared with will be able to deploy their pipelines into this AWS account through it, with the account&apos;s CDK bootstrap roles.</p>
          : <p>Teams will no longer deploy new pipelines through this connector. Pipelines already deployed stay linked and keep running.</p>;
      }
      return p.body.shareWithTeams
        ? <p>Teams will see this connector and use it for their pipelines in its AWS account.</p>
        : <p>Teams will no longer Re-run or Stop their pipelines through this connector; their links to it are cleared.</p>;
    },
  },
  test: {
    send: (p, stepUpToken) => api.testPipelineRunner(p.runner.id, stepUpToken),
    title: (p) => `Test ${p.runner.label}?`,
    action: (p) => `Send a test request to the account connector ${p.runner.label}`,
    details: () => <p>The platform sends the connector a signed ping now. If it answers, paused deliveries resume.</p>,
  },
  confirmAccount: {
    send: (p, stepUpToken) => api.confirmPipelineRunnerAccount(p.runner.id, stepUpToken),
    title: (p) => `Accept ${connectorMove(p.runner).what} ${connectorMove(p.runner).value} for ${p.runner.label}?`,
    action: (p) => `Accept the ${connectorMove(p.runner).what} of the account connector ${p.runner.label}`,
    details: (p) => (
      <p>
        {p.runner.label} was set up in {connectorSecondary(p.runner)} and now answers from {connectorNewLocation(p.runner)}.
        Accept it only if you moved or redeployed the connector there yourself: the platform then delivers to it again.
      </p>
    ),
  },
  makeDefault: {
    send: (p, stepUpToken) => api.setDefaultPipelineRunner(p.runner.id, stepUpToken),
    title: (p) => `Make ${p.runner.label} the default connector?`,
    action: (p) => `Make ${p.runner.label} the organization's default account connector`,
    details: () => (
      <p>
        Deploys, the Source connection list and repository reads use it when nobody chooses a connector — after a pipeline&apos;s
        own last deploy connector, and only when it can do the job (healthy, allowed region and pipeline name).
      </p>
    ),
  },
  clearDefault: {
    send: (_p, stepUpToken) => api.clearDefaultPipelineRunner(stepUpToken),
    title: () => 'Clear the default connector?',
    action: (p) => `Stop using ${p.runner.label} as the organization's default account connector`,
    details: () => <p>With no default, the only connector that can do the job is used — otherwise people choose one each time.</p>,
  },
  revoke: {
    send: (p, stepUpToken) => api.revokePipelineRunner(p.runner.id, stepUpToken),
    title: (p) => `Revoke ${p.runner.label}?`,
    action: (p) => `Revoke the account connector ${p.runner.label}`,
    details: (p) => (
      <p>
        Re-run and Stop will no longer reach pipelines through this connector{p.runner.shareWithTeams ? ', for this organization or its teams' : ''}.
        {p.runner.pipelineCount > 0 && <> <strong data-testid="runner-revoke-affected">{pipelinesCount(p.runner.pipelineCount)} linked to it will need another connector.</strong></>}
        {' '}Pending requests expire. This cannot be undone. The connector stack stays in
        your AWS account — remove it with <code>pipeline-manager infra remove-account</code>.
      </p>
    ),
  },
  upgrade: {
    send: (p, stepUpToken) => api.upgradePipelineRunner(p.runner.id, stepUpToken),
    title: (p) => `Upgrade ${p.runner.label} to ${p.runner.latestVersion}?`,
    action: (p) => `Upgrade the account connector ${p.runner.label}`,
    details: () => <div className="space-y-2"><UpgradeConsequence /></div>,
  },
  upgradeAll: {
    send: (p, stepUpToken) => api.upgradePipelineRunners(p.runners.map((r) => r.id), stepUpToken),
    title: (p) => `Upgrade ${p.runners.length} connectors?`,
    action: (p) => `Upgrade ${p.runners.length} account connectors`,
    details: (p) => (
      <div className="space-y-2">
        <ul className="list-disc pl-5 space-y-0.5" data-testid="upgrade-all-list">
          {p.runners.map((r) => (
            <li key={r.id}><strong>{r.label}</strong>: <span className="font-mono">{r.version ?? 'unknown'}</span> → <span className="font-mono">{r.latestVersion}</span></li>
          ))}
        </ul>
        <UpgradeConsequence />
        <p>
          Each one starts in this order. Your organization can request {RUNNER_UPGRADES_PER_HOUR} upgrades an hour: any past that,
          and any that cannot start, are listed afterwards with the reason.
        </p>
      </div>
    ),
  },
};

/** What the page's one step-up dialog shows and sends for `p`. (The casts are
 *  TypeScript's correlated-union limit: indexing by `p.kind` loses the link
 *  between the key and `p`.) */
export interface DialogSpec {
  send: (stepUpToken: string) => Promise<Sent>;
  title: string;
  action: string;
  details: ReactNode;
}
export function writeSpec(p: PendingWrite, parentOrgName?: string): DialogSpec {
  if (isKeyWrite(p)) {
    const spec = keyWriteSpec(p);
    return { send: (t) => spec.send(p, t), title: spec.title(p), action: spec.action, details: spec.details(p, parentOrgName) };
  }
  const spec = PENDING_WRITES[p.kind] as unknown as WriteSpec<WriteKind>;
  return { send: (t) => spec.send(p, t), title: spec.title(p), action: spec.action(p), details: spec.details(p) };
}

/** What a key write refused by the per-org limit (5 an hour) says. */
export const KEY_WRITE_RATE_LIMIT_COPY = 'Signing key changes are limited to 5 an hour for each organization. Try again later.';

/** The error line for a refused write: a connector code's copy, the key-write limit, or the server's sentence. */
export function writeErrorMessage(e: unknown, p: PendingWrite | null): string {
  if (p && isKeyWrite(p)) {
    if (e instanceof ApiError && e.statusCode === 429) return KEY_WRITE_RATE_LIMIT_COPY;
    return runnerWriteErrorMessage(e, 'Could not change the signing key');
  }
  if (p?.kind === 'upgrade' || p?.kind === 'upgradeAll') return runnerWriteErrorMessage(e, 'Could not start the upgrade');
  return runnerWriteErrorMessage(e, 'Could not save the connector');
}
