// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { CheckCircle2, Circle, CircleDot, Rocket, XCircle } from 'lucide-react';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { DeployNeedsMfa } from '@/components/pipeline/DeployNeedsMfa';
import { NoDeployableRunner } from '@/components/pipeline/NoDeployableRunner';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { FormField } from '@/components/ui/FormField';
import { LoadingSpinner } from '@/components/ui/Loading';
import { RetryError } from '@/components/ui/RetryError';
import { Select } from '@/components/ui/Select';
import { TAP_TARGET } from '@/components/ui/responsive';
import { useFetch } from '@/hooks/useFetch';
import { useDeployRequestTracker } from '@/hooks/useDeployRequestTracker';
import { useMutation } from '@/hooks/useMutation';
import { useSessionAssurance } from '@/hooks/useSessionAssurance';
import api from '@/lib/api';
import { githubTokenSecretName, githubTokenStoreCommand } from '@pipeline-builder/api-core/pipeline-source';
import { CodeBlock } from '@/components/ui/CodeBlock';
import type { DeployRequestDto, DeployTargetsDto, QueuedDeployDto } from '@/lib/api/domains/pipelines';
import { ApiError, stepUpReplayFailed } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';
import {
  DEPLOY_PANEL_ANCHOR, DEPLOY_STATUS_LABEL, DEPLOY_TARGET_REASON_COPY, DORA_HELP_HREF, deployedTriggerCopy, deployFailureCopy, deployStageSteps,
  defaultSkippedCopy, deployTargetLabel, isActiveDeployStatus, preselectTarget, targetLabel, isEndedDeployStatus, logHintGuidance, pipelineRunsHref,
} from '@/lib/pipeline-deploys';
import { RUNNERS_UNAVAILABLE_COPY, connectorHref, pipelineSourceEditHref, runnerWriteErrorMessage } from '@/lib/pipeline-runners';

type TargetRunner = DeployTargetsDto['runners'][number];

/** What the step-up dialog will send. */
interface DeployChoice { runnerId: string; region: string; label: string }

/** A runner and region picked before the panel mounted (the create form's "Deploy with"); `label` names it when it can no longer deploy. */
export interface DeployStartChoice { runnerId: string; region: string; label?: string }

/**
 * What the panel is doing, for a heading around it: reading the targets;
 * choosing a runner (nothing started — also when none can deploy); confirming
 * the step-up; a deploy running; deployed (or already deployed); failed.
 */
export type DeployPanelPhase = 'loading' | 'choosing' | 'confirming' | 'deploying' | 'deployed' | 'failed';

/** "It is deployed" plus how it runs (its source trigger, read from the pipeline) and where its runs show. */
function DeployedCallout({ pipelineId, deploy, sourceProvider }: { pipelineId: string; deploy: DeployRequestDto; sourceProvider?: string }) {
  const pipeline = useFetch(async () => (await api.getPipelineById(pipelineId)).data?.pipeline ?? null, [pipelineId]);
  const source = pipeline.data?.props?.synth?.source as { type?: unknown } | undefined;
  // DORA lead time resolves a GitHub repository's commits with the org's token
  // secret in the deploy account (pipeline-events' in-account SCM lookup);
  // without it the lookups go unauthenticated and are rate-limited.
  const onGitHub = source?.type === 'github' || (source?.type === 'codestar' && sourceProvider === 'github');
  const orgId = pipeline.data?.orgId;
  // Whether that token is ALREADY stored, asked of the runner that deployed it
  // (the same account and region). The hint is shown only when the runner says
  // it isn't there: QA 2026-12-07 saw it asked for while the secret existed.
  const repo = (source as { options?: { repo?: unknown } } | undefined)?.options?.repo;
  const tokenStored = useFetch(async (signal) => {
    if (!onGitHub || typeof repo !== 'string' || !repo.includes('/')) return null;
    const res = await api.getSourceOptions({ gitUrl: `https://github.com/${repo}`, runnerId: deploy.runnerId, region: deploy.region }, { signal });
    return res.data?.available ? res.data.githubToken !== null : null;
  }, [onGitHub, repo, deploy.runnerId, deploy.region]);
  const askForToken = onGitHub && !!orgId && tokenStored.data === false;
  return (
    <Callout variant="success" title={`Deployed to ${deploy.runnerLabel} (${deploy.region}).`}>
      <p>
        The pipeline is deployed and registered: its runs, reports and DORA metrics start from its first execution.
        {source ? ` ${deployedTriggerCopy(source)}` : ''}
      </p>
      <p className="mt-1"><Link href={pipelineRunsHref(pipelineId)} className="action-link">See its runs →</Link></p>
      {askForToken && (
        <p className="mt-1 text-xs" data-testid="dora-github-token">
          For DORA lead time, store a GitHub token at {githubTokenSecretName(orgId)} in this AWS account.{' '}
          <Link href={DORA_HELP_HREF} className="action-link">DORA metrics help</Link>
        </p>
      )}
      {askForToken && (
        <CodeBlock className="mt-1" code={githubTokenStoreCommand(undefined, deploy.region || undefined)} language="bash" />
      )}
    </Callout>
  );
}

const startErrorMessage = (e: unknown) => runnerWriteErrorMessage(e, 'Could not start the deploy');
const cancelErrorMessage = (e: unknown) => runnerWriteErrorMessage(e, 'Could not cancel the deploy');

/** Why the page stopped following a deploy: past its deadline, or a refused read of its progress. */
function lostMessage(lost: unknown): string {
  if (lost instanceof ApiError) return `Could not read this deploy's progress: ${lost.message.replace(/\.?$/, '.')} Reload the page to see its result.`;
  return 'It is taking longer than its deadline. Reload the page to see its result.';
}

/** The deploy's stages as an ordered list: done, current, pending (or the one it failed in). */
function StageSteps({ deploy }: { deploy: DeployRequestDto }) {
  const steps = deployStageSteps(deploy.stage, deploy.status);
  return (
    <ol className="space-y-1 text-sm" data-testid="deploy-stage-steps" aria-label="Deploy steps">
      {steps.map((s) => (
        <li key={s.stage} className="flex items-center gap-2" aria-current={s.state === 'current' ? 'step' : undefined}>
          {s.state === 'done' && <CheckCircle2 className="w-4 h-4 text-success" aria-hidden="true" />}
          {s.state === 'current' && <CircleDot className="w-4 h-4 text-brand" aria-hidden="true" />}
          {s.state === 'pending' && <Circle className="w-4 h-4 text-fg-subtle" aria-hidden="true" />}
          {s.state === 'failed' && <XCircle className="w-4 h-4 text-danger" aria-hidden="true" />}
          <span className={s.state === 'pending' ? 'text-fg-subtle' : 'text-fg'}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * Deploy a never-deployed pipeline through a pipeline runner: the runner's
 * CodeBuild deploy job deploys it into the runner's AWS account and registers
 * it. Runner states:
 *  - none deployable → why (each eligible runner's reason) + the setup command;
 *  - exactly one → pre-selected, one "Deploy to <label> (<region>)" button;
 *  - several → a dropdown (non-deployable ones disabled with their reason).
 * A region select appears when the chosen runner allows several. Every start
 * goes through ONE StepUpModal (the route is step-up gated and MFA-grade).
 * The deploy is then followed (stage steps, Cancel), and a failure reads its
 * code's copy, next steps and where the build log is, with Retry / Change
 * runner when it is retryable. The latest deploy is resumed on mount.
 */
export function DeployPipelinePanel({ pipelineId, onDeployed, onDeployability, onPhase, autoStart, preselect, sourceProvider, className = '' }: {
  pipelineId: string;
  /**
   * The Git provider of the pipeline's repository, when the opener knows it (the
   * create flow's repository analysis): a CodeConnections source's props do not
   * say which provider it reads. A `github` source type is GitHub regardless.
   */
  sourceProvider?: string;
  /** What the panel is doing now (reported on every change), for the heading around it. */
  onPhase?: (phase: DeployPanelPhase) => void;
  /** Called once when a deploy followed here finishes deployed. */
  onDeployed?: () => void;
  /** Whether a runner can deploy this pipeline now (reported on every targets read). */
  onDeployability?: (canDeploy: boolean) => void;
  /**
   * Create and deploy: open the step-up for this runner and region at once —
   * unless the pipeline is already registered or has a deploy running (followed
   * instead), or the runner can no longer deploy it (the normal choice). Once.
   */
  autoStart?: DeployStartChoice;
  /**
   * Create only: the runner and region the person picked under "Deploy with",
   * selected here without starting anything. Outranks the server's preferred
   * pick; ignored (the server's pick stands) when it can no longer deploy.
   */
  preselect?: DeployStartChoice;
  className?: string;
}) {
  // Deploying needs an MFA-grade session: below it no deploy is offered (null until known).
  const aal = useSessionAssurance(null);
  const mfaBlocked = aal === 1;
  const targets = useFetch(
    async (signal) => (await api.getDeployTargets(pipelineId, { signal })).data ?? null,
    [pipelineId],
  );
  const onDeployedRef = useRef(onDeployed);
  useEffect(() => { onDeployedRef.current = onDeployed; });
  const tracker = useDeployRequestTracker(pipelineId, {
    onSettled: (d) => { if (d.status === 'deployed') onDeployedRef.current?.(); },
  });
  const [picked, setPicked] = useState<string | null>(preselect?.runnerId ?? null);
  const [pickedRegion, setPickedRegion] = useState<string | null>(preselect?.region ?? null);
  const [confirm, setConfirm] = useState<DeployChoice | null>(null);
  // The deploy a cancel was accepted for (a running one keeps running until its build stops).
  const [cancelRequested, setCancelRequested] = useState<string | null>(null);

  const t = targets.data;
  const { deploy, follow } = tracker;
  // The deploy on show now, for answers that arrive after it may have changed.
  const shownRequestId = useRef<string | null>(null);
  shownRequestId.current = deploy?.requestId ?? null;

  // The targets name an active deploy the latest read did not (a race with another tab): follow it —
  // ONCE per id. The targets are a snapshot: after that deploy ends, Change runner / Retry must not
  // send the panel back to it.
  const activeId = t?.activeRequestId ?? null;
  const autoFollowed = useRef<string | null>(null);
  useEffect(() => {
    if (!activeId || !tracker.resumed || autoFollowed.current === activeId) return;
    autoFollowed.current = activeId;
    if (deploy?.requestId !== activeId) follow(activeId);
  }, [activeId, tracker.resumed, deploy?.requestId, follow]);

  const deployable = useMemo(() => (t?.runners ?? []).filter((r) => r.deployable), [t]);
  // The server's runner-choice order (pipeline's last deploy, org default, only one, last used) preselects.
  const { selected, region } = preselectTarget<TargetRunner>(t, picked, pickedRegion);
  const runnerId = selected?.id ?? null;

  const canDeploy = !!t && t.available && !t.alreadyDeployed && deployable.length > 0;
  const onDeployabilityRef = useRef(onDeployability);
  useEffect(() => { onDeployabilityRef.current = onDeployability; });
  useEffect(() => { if (t) onDeployabilityRef.current?.(canDeploy); }, [t, canDeploy]);

  // Create and deploy: the one step-up, once the targets (and the latest deploy) are read.
  const autoStarted = useRef(false);
  // The runner Create and deploy chose that can no longer deploy it (said, not silently swapped).
  const [autoStartLost, setAutoStartLost] = useState<string | null>(null);
  useEffect(() => {
    if (!autoStart || autoStarted.current || !t || !tracker.resumed || tracker.following || aal === null) return;
    autoStarted.current = true;
    // Below MFA the step-up would only be refused: the panel says what's needed instead.
    if (mfaBlocked) return;
    if (deploy || !t.available || t.alreadyDeployed || t.activeRequestId) return;
    const r = deployable.find((x) => x.id === autoStart.runnerId);
    if (!r || !r.regions.includes(autoStart.region)) {
      setAutoStartLost(t.runners.find((x) => x.id === autoStart.runnerId)?.label ?? autoStart.label ?? 'The connector you chose');
      return;
    }
    setPicked(r.id);
    setPickedRegion(autoStart.region);
    setConfirm({ runnerId: r.id, region: autoStart.region, label: deployTargetLabel(r, autoStart.region) });
  }, [autoStart, t, tracker.resumed, tracker.following, deploy, deployable, aal, mfaBlocked]);

  // A refusal of the start that names the deploy already running: follow it instead. True when handled.
  const followRunning = (e: unknown): boolean => {
    if (!(e instanceof ApiError) || e.code !== 'DEPLOY_IN_PROGRESS' || typeof e.details?.requestId !== 'string') return false;
    startDeploy.reset();
    follow(e.details.requestId);
    return true;
  };

  const startDeploy = useMutation({
    fn: async (choice: DeployChoice, stepUpToken: string) => {
      const res = await api.startPipelineDeploy(pipelineId, { runnerId: choice.runnerId, region: choice.region }, stepUpToken);
      if (!res.success || !res.data) throw new Error(res.message || 'The deploy was refused');
      return res.data;
    },
    scopeKey: pipelineId,
    formatError: startErrorMessage,
    onSuccess: (queued, choice) => { cancelDeploy.reset(); tracker.track(queued, choice.runnerId); },
    onStepUpResumed: (replay, choice) => {
      const queued = (replay as { data?: QueuedDeployDto } | undefined)?.data;
      if (queued) { cancelDeploy.reset(); tracker.track(queued, choice.runnerId); }
    },
    onError: (e) => {
      if (followRunning(e)) return;
      if (e instanceof ApiError && (e.code === 'DEPLOY_RUNNER_REQUIRED' || e.code === 'RUNNER_NOT_DEPLOYABLE')) void targets.refetch();
    },
    // The global dialog toasts a failed replay; one that names the running deploy is followed too.
    onStepUpAbandoned: (reason) => { if (stepUpReplayFailed(reason)) followRunning(reason); },
  });
  const startError = startDeploy.error || null;

  const cancelDeploy = useMutation({
    fn: async (d: DeployRequestDto) => {
      const res = await api.cancelPipelineDeploy(pipelineId, d.requestId);
      if (!res.success) throw new Error(res.message || 'The cancel was refused');
      return res.data;
    },
    scopeKey: pipelineId,
    formatError: cancelErrorMessage,
    // The answer is the deploy as it is now: a queued one is already cancelled, a running one
    // stops once its build has. Show it at once rather than at the next read.
    onSuccess: (d) => {
      if (!d || typeof d.requestId !== 'string') return;
      // Only while the panel still shows that deploy: a slow answer for one that
      // ended meanwhile (and was retried) must not pull it off the new deploy.
      if (shownRequestId.current !== d.requestId) return;
      setCancelRequested(d.requestId);
      follow(d.requestId, d);
    },
  });
  const cancelError = cancelDeploy.error || null;

  const changeRunner = () => { tracker.clear(); setPicked(null); startDeploy.reset(); cancelDeploy.reset(); void targets.refetch(); };

  const phase: DeployPanelPhase = confirm ? 'confirming'
    : deploy && isActiveDeployStatus(deploy.status) ? 'deploying'
      : deploy?.status === 'deployed' || (!deploy && t?.alreadyDeployed) ? 'deployed'
        : deploy ? 'failed'
          : !t || !tracker.resumed || tracker.following ? 'loading'
            : 'choosing';
  const onPhaseRef = useRef(onPhase);
  useEffect(() => { onPhaseRef.current = onPhase; });
  useEffect(() => { onPhaseRef.current?.(phase); }, [phase]);

  let body: ReactNode;
  if (targets.error && !t) {
    body = <RetryError message={formatError(targets.error, 'Could not load the account connectors that can deploy this pipeline')} onRetry={targets.refetch} />;
  } else if (!t || !tracker.resumed || (!deploy && tracker.following)) {
    // The latest deploy, or one the server named, is still being read.
    body = <LoadingSpinner size="sm" />;
  } else if (deploy && isActiveDeployStatus(deploy.status)) {
    const cancelAccepted = cancelRequested === deploy.requestId;
    body = (
      <div className="space-y-3" data-testid="deploy-progress" data-live-progress>
        <p className="text-sm text-fg flex flex-wrap items-center gap-x-2 gap-y-1 break-words" role="status">
          <LoadingSpinner size="sm" label={null} />
          {DEPLOY_STATUS_LABEL[deploy.status]}: <strong>{deployTargetLabel({ label: deploy.runnerLabel, isOwn: true, ownerOrgName: null }, deploy.region)}</strong>
        </p>
        <StageSteps deploy={deploy} />
        {tracker.lost != null && (
          <Callout variant="warning">{lostMessage(tracker.lost)}</Callout>
        )}
        {cancelError && <Callout variant="danger">{cancelError}</Callout>}
        {cancelAccepted && <p className="text-sm text-fg-muted" role="status">Cancel requested: the connector is stopping the build.</p>}
        <Button type="button" size="sm" variant="danger-outline" className={`max-sm:w-full ${TAP_TARGET}`} disabled={cancelDeploy.pending || cancelAccepted} onClick={() => void cancelDeploy.run(deploy)}>
          Cancel deploy
        </Button>
      </div>
    );
  } else if (deploy && deploy.status === 'deployed') {
    body = <DeployedCallout pipelineId={pipelineId} deploy={deploy} sourceProvider={sourceProvider} />;
  } else if (deploy && isEndedDeployStatus(deploy.status)) {
    const copy = deployFailureCopy(deploy.errorCode, deploy.failureClass);
    const retryable = deploy.retryable || deploy.status === 'cancelled' || deploy.status === 'expired';
    const retryRunner = deployable.find((r) => r.id === deploy.runnerId);
    body = (
      <div className="space-y-3" data-testid="deploy-failure">
        <Callout variant={deploy.status === 'cancelled' ? 'neutral' : 'danger'} title={copy.title}>
          <p>{copy.body}</p>
          <ul className="list-disc ml-5 mt-1">
            {copy.nextSteps.map((s) => <li key={s}>{s}</li>)}
          </ul>
          {copy.link === 'runners' && <p className="mt-1"><Link href={connectorHref(deploy.runnerId)} className="action-link">Open the connector in Account connectors</Link></p>}
          {copy.link === 'source' && <p className="mt-1"><Link href={pipelineSourceEditHref(pipelineId)} className="action-link">Change the source connection</Link></p>}
          {deploy.logHint && (
            <p className="mt-2 text-xs" data-testid="deploy-log-hint">{logHintGuidance(deploy.logHint)}</p>
          )}
        </Callout>
        <StageSteps deploy={deploy} />
        {startError && <Callout variant="danger">{startError}</Callout>}
        {mfaBlocked && <DeployNeedsMfa />}
        <div className="flex flex-wrap gap-2">
          {retryable && retryRunner && !mfaBlocked && (
            <Button type="button" size="sm" className={`max-sm:flex-1 ${TAP_TARGET}`} onClick={() => setConfirm({ runnerId: retryRunner.id, region: deploy.region, label: deployTargetLabel(retryRunner, deploy.region) })}>
              Retry on {deploy.runnerLabel}
            </Button>
          )}
          <Button type="button" size="sm" variant="secondary" className={`max-sm:flex-1 ${TAP_TARGET}`} onClick={changeRunner}>
            {retryable ? 'Change connector' : 'Deploy again once fixed'}
          </Button>
        </div>
      </div>
    );
  } else if (!t.available) {
    const c = RUNNERS_UNAVAILABLE_COPY[t.unavailableReason ?? 'paused'];
    body = <Callout variant="warning" title={c.title}>{c.body}</Callout>;
  } else if (t.alreadyDeployed) {
    body = (
      <Callout variant="info">
        This pipeline is already deployed.{' '}
        <Link href={`/dashboard/pipelines/${encodeURIComponent(pipelineId)}`} className="action-link">Open pipeline</Link>
      </Callout>
    );
  } else if (deployable.length === 0) {
    body = <NoDeployableRunner targets={t} onRecheck={targets.refetch} />;
  } else {
    // The button names the runner and region; the dialog also names a sharing org.
    const label = selected && region ? `${selected.label} (${region})` : null;
    body = (
      <div className="space-y-3">
        {autoStartLost && (
          <Callout variant="warning"><span data-testid="deploy-autostart-fallback">{autoStartLost} can no longer deploy it — choose another.</span></Callout>
        )}
        <p className="text-sm text-fg-muted">
          An account connector deploys the pipeline into its own AWS account with that account&apos;s CDK bootstrap roles, then registers it.
        </p>
        {t.defaultSkipped && <p className="text-xs text-fg-subtle" data-testid="default-runner-skipped">{defaultSkippedCopy(t.defaultSkipped)}</p>}
        {deployable.length > 1 && (
          <FormField label="Account connector">
            <Select value={runnerId ?? ''} onChange={(e) => { setPicked(e.target.value || null); setPickedRegion(null); }}>
              <option value="">Choose a connector…</option>
              {t.runners.map((r) => (
                <option key={r.id} value={r.id} disabled={!r.deployable}>
                  {targetLabel(r)}
                  {!r.deployable && r.reason ? ` — ${DEPLOY_TARGET_REASON_COPY[r.reason]}` : ''}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {selected && selected.regions.length > 1 && (
          <FormField label="Region">
            <Select value={region ?? ''} onChange={(e) => setPickedRegion(e.target.value)}>
              {selected.regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </FormField>
        )}
        {deployable.length === 1 && t.runners.length > 1 && (
          <p className="text-xs text-fg-subtle">
            {t.runners.filter((r) => !r.deployable).map((r) => `${r.label}: ${r.reason ? DEPLOY_TARGET_REASON_COPY[r.reason] : 'cannot deploy it'}`).join('; ')}.
          </p>
        )}
        {startError && <Callout variant="danger">{startError}</Callout>}
        {mfaBlocked && <DeployNeedsMfa />}
        {selected && region && label && !mfaBlocked && (
          <Button type="button" size="sm" className={`max-sm:w-full ${TAP_TARGET}`} onClick={() => setConfirm({ runnerId: selected.id, region, label: deployTargetLabel(selected, region) })}>
            <Rocket className="w-4 h-4 mr-1 shrink-0" aria-hidden="true" />
            Deploy to {label}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div id={DEPLOY_PANEL_ANCHOR} tabIndex={-1} className={['space-y-2 scroll-mt-6 outline-none', className].filter(Boolean).join(' ')} data-testid="deploy-pipeline-panel">
      <h2 className="text-sm font-semibold text-fg">Deploy through an account connector</h2>
      {/* A followed deploy that could not be read even once: there is nothing else to show it on. */}
      {!deploy && tracker.lost != null && <Callout variant="warning">{lostMessage(tracker.lost)}</Callout>}
      {body}
      {confirm && (
        <StepUpModal
          title={`Deploy to ${confirm.label}?`}
          action={`Deploy this pipeline through the account connector ${confirm.label}`}
          details={(
            <p>
              The connector&apos;s deploy job synthesizes this pipeline and deploys it into the connector&apos;s AWS account
              ({confirm.region}) with that account&apos;s CDK bootstrap roles, then registers it here.
            </p>
          )}
          onConfirmed={async (stepUpToken) => { await startDeploy.run(confirm, stepUpToken); }}
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
