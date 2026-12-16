// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Rocket } from 'lucide-react';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { InfoAlert } from '@/components/ui/InfoAlert';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { identityMismatchText } from '@/lib/pipeline-identity-mismatch';
import type { RegistryIdentityMismatch } from '@/lib/api/domains/pipelines';
import { PanelLoading } from '@/components/ui/Loading';
import { DEPLOY_PANEL_ANCHOR } from '@/lib/pipeline-deploys';
import type { DeployPanelPhase, DeployStartChoice } from './DeployPipelinePanel';

// Loaded on first render, as its own chunk.
const DeployPipelinePanel = dynamic(() => import('./DeployPipelinePanel').then((mod) => mod.DeployPipelinePanel), { loading: PanelLoading });

/**
 * What to tell someone about a pipeline that has no deploy registration yet.
 *
 * A pipeline created in the dashboard (Generate from Git, manual create, a
 * template) is only a CONFIG: nothing runs until it is deployed, and nothing
 * reports until it is registered. The facts the copy below relies on:
 *
 *  - A pipeline runner with deploys enabled (`setup-account --deploy`)
 *    deploys it into the runner's AWS account and registers it
 *    (DeployPipelinePanel) — the dashboard's way.
 *  - `pipeline-manager pipeline deploy --id <id>` deploys it and registers it
 *    from a machine with AWS credentials — the alternative.
 *  - Run pipeline does NOT deploy: it starts an already-deployed CodePipeline
 *    through the org's pipeline runner (found by its `pb.pipeline-id` tag). For
 *    a never-deployed pipeline the runner finds nothing to start.
 *  - A pipeline deployed any other way (CDK directly, CI, a runner-driven
 *    deploy) registers itself on its first pipeline event, once the events
 *    forwarder is set up (`pipeline-manager setup-account`).
 */

/** The CLI command that deploys (and registers) a pipeline. */
function deployCommand(pipelineId: string): string {
  return `pipeline-manager pipeline deploy --id ${pipelineId}`;
}

/** Where the Deployments page opens its Register deployment form for one pipeline. */
function registerDeploymentHref(pipelineId: string): string {
  return `/dashboard/deployments?register=${encodeURIComponent(pipelineId)}`;
}

/**
 * The pipeline page's banner for an UNREGISTERED pipeline (renders nothing when
 * registered). `hasEvents` tells the two states apart: false is the normal
 * state right after create (never deployed); true means it has reported before,
 * so it was deployed and its registration has since gone.
 */
export function PipelineRegistrationBanner({ pipelineId, registered, hasEvents, runnerCanDeploy = false, onRegister, className }: {
  pipelineId: string;
  registered: boolean;
  hasEvents?: boolean;
  /**
   * The page's deploy panel has a runner that can deploy this pipeline: the
   * banner is then just "Not deployed yet — Deploy" (to the panel). Otherwise
   * it explains the CLI alternative too.
   */
  runnerCanDeploy?: boolean;
  /** Open the Register deployment dialog on this page; without it, the action links to the Deployments page. */
  onRegister?: () => void;
  className?: string;
}) {
  if (registered) return null;
  const registerAction = onRegister
    ? <button type="button" onClick={onRegister} className="action-link">Register deployment</button>
    : <Link href={registerDeploymentHref(pipelineId)} className="action-link">Register deployment</Link>;
  if (hasEvents) {
    return (
      <WarningAlert
        className={className}
        message={(
          <>
            <strong>Deployed but not registered.</strong> This pipeline has reported runs before, but it has no
            deploy registration now, so new runs, reports and DORA metrics are not recorded. It registers itself
            on its next pipeline event; to register it now, use{' '}
            {registerAction}.
          </>
        )}
      />
    );
  }
  if (runnerCanDeploy) {
    return (
      <InfoAlert
        className={className}
        message={(
          <span data-testid="not-deployed-banner"><strong>Not deployed yet</strong> — <a href={`#${DEPLOY_PANEL_ANCHOR}`} className="action-link">Deploy</a></span>
        )}
      />
    );
  }
  return (
    <InfoAlert
      className={className}
      message={(
        <>
          <strong>Not deployed yet.</strong> Runs, reports and DORA metrics start after the first deploy. Deploy it
          through an account connector with deploys enabled, or with <code>{deployCommand(pipelineId)}</code>. Run pipeline only starts a pipeline that is already deployed
          (through your account connector); it does not deploy one. Deployed it another way (CDK, CI)? It registers
          itself on its first pipeline event, or use{' '}
          {registerAction}.
        </>
      )}
    />
  );
}

/** The next-step section's heading (and its landmark name) and lead, by where the deploy stands. */
const NEXT_STEP_COPY = {
  next: {
    heading: 'Next step: deploy it',
    label: 'Next step: deploy',
    lead: 'The pipeline is saved but not deployed: nothing runs, and its runs, reports and DORA metrics stay empty until it is.',
  },
  deploying: {
    heading: 'Deploying it',
    label: 'Deploying it',
    lead: 'The pipeline is saved. Confirm it\'s you to start the deploy; it registers for reporting once it finishes. If the deploy fails, the pipeline stays saved — retry it or pick another connector here, or later from its page.',
  },
  deployed: { heading: 'Deployed', label: 'Deployed', lead: 'The pipeline is saved and deployed.' },
  failed: {
    heading: 'The deploy failed',
    label: 'The deploy failed',
    lead: 'The pipeline stays saved — retry the deploy or pick another connector here, or later from its page.',
  },
} as const;

/**
 * The create flows' success state: the pipeline exists, and deploying it is the
 * next step — through a pipeline runner here, or (only while no runner can
 * deploy it) with the CLI. `autoStart` is Create and deploy: the panel opens
 * its one step-up for that runner at once, follows the deploy, and the
 * pipeline registers when it finishes (a failure keeps the saved pipeline,
 * with Retry / Change runner).
 */
export function DeployNextStep({ pipelineId, autoStart, preselect, onDeployed, onPhase, sourceProvider, className = '' }: {
  pipelineId: string;
  /** The repository's Git provider, when the create flow analyzed it (see DeployPipelinePanel). */
  sourceProvider?: string;
  autoStart?: DeployStartChoice;
  /** Create only: the runner and region picked on the form, selected (not started) — see DeployPipelinePanel. */
  preselect?: DeployStartChoice;
  /** The panel's phase, on every change (an opener closing mid-deploy says it continues). */
  onPhase?: (phase: DeployPanelPhase) => void;
  /** Called once when the deploy followed here finishes deployed (e.g. the dashboard refreshes). */
  onDeployed?: () => void;
  className?: string;
}) {
  // Unknown until the panel has read the targets: the CLI alternative shows only when none can deploy.
  const [runnerCanDeploy, setRunnerCanDeploy] = useState<boolean | null>(null);
  // The panel's real phase: the heading follows it, so a cancelled Create-and-deploy step-up does not keep saying "Deploying it".
  const [phase, setPhaseState] = useState<DeployPanelPhase>('loading');
  const setPhase = (p: DeployPanelPhase) => { setPhaseState(p); onPhase?.(p); };
  const deploying = phase === 'confirming' || phase === 'deploying' || (phase === 'loading' && !!autoStart);
  const { heading, label, lead } = NEXT_STEP_COPY[phase === 'deployed' || phase === 'failed' ? phase : deploying ? 'deploying' : 'next'];
  return (
    <section aria-label={label} className={['rounded-xl border border-default p-4 space-y-3 min-w-0', className].filter(Boolean).join(' ')}>
      {/* Announced as it changes (deploying → deployed / failed): the panel below is mostly visual progress. */}
      <div role="status" className="space-y-3">
        <div className="flex items-center gap-2">
          <Rocket className="w-4 h-4 text-fg-muted" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-fg">{heading}</h3>
        </div>
        <p className="text-sm text-fg-muted">{lead}</p>
      </div>
      <DeployPipelinePanel pipelineId={pipelineId} autoStart={autoStart} preselect={preselect} onDeployed={onDeployed} onDeployability={setRunnerCanDeploy} onPhase={setPhase} sourceProvider={sourceProvider} />
      {runnerCanDeploy === false && (
        <>
          <p className="text-sm text-fg-muted">Or deploy it from a machine with AWS credentials for the target account:</p>
          <CodeBlock code={deployCommand(pipelineId)} language="bash" />
        </>
      )}
      <p className="text-xs text-fg-subtle">
        The deploy registers the pipeline for reporting. Run pipeline starts an already-deployed pipeline; it
        does not deploy one. A pipeline deployed another way registers itself on its first pipeline event.
      </p>
      <Link href={`/dashboard/pipelines/${encodeURIComponent(pipelineId)}`} className="action-link text-sm">Open pipeline →</Link>
    </section>
  );
}

/** The pipeline page's warning for a registration recorded under other names (renders nothing otherwise). */
export function PipelineIdentityMismatchWarning({ mismatch, className }: { mismatch: RegistryIdentityMismatch | null | undefined; className?: string }) {
  if (!mismatch) return null;
  return <WarningAlert className={className} message={identityMismatchText(mismatch)} />;
}
