// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { DeployTargetRunnerDto, DeployTargetsBaseDto, PrefixAllowlistFixDto } from '@pipeline-builder/api-core/pipeline-runners';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { EnableDeploysInAws, useRecheckWhileEnabling } from '@/components/pipeline/EnableDeploysInAws';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { TAP_TARGET } from '@/components/ui/responsive';
import api from '@/lib/api';
import type { PipelineRunnerTestResult } from '@/lib/api/domains/pipelines';
import { continueAfterStepUp, stepUpReplayFailed } from '@/lib/api/errors';
import { DEPLOY_SETUP_COMMAND, DEPLOY_TARGET_REASON_COPY } from '@/lib/pipeline-deploys';
import { ACCOUNT_CONNECTORS_HREF, runnerTestFailureCopy, runnerWriteErrorMessage } from '@/lib/pipeline-runners';

type WidenFix = Extract<PrefixAllowlistFixDto, { kind: 'widen' }>;

/**
 * What follows a `prefix_mismatch` reason: who can widen the allowlist. Only
 * the owning organization can (its stack, in its AWS account), and there only
 * a runner admin: setup-account re-registers the runner through the runner
 * admin routes, so the server sends the `widen` fix (with its command) to a
 * runner admin only, and nobody else is handed the command. A
 * pipeline whose name carries another organization's identity is never
 * admitted by widening. The organization of a pipeline is fixed; its NAME is
 * not (while it is not deployed), so renaming it is the other way.
 */
function prefixMismatchCopy(r: DeployTargetRunnerDto): string {
  if (!r.isOwn) return ` — only its owner, ${r.ownerOrgName ?? 'the organization that shares it'}, can widen it`;
  const fix = r.prefixFix;
  if (fix?.kind === 'other_organization') {
    return ` — this pipeline's name carries another organization's identity (${fix.pipelineOrganization}), and this connector belongs to ${fix.runnerOrganization} `
      + `and can't be widened to another organization's pipelines. Rename the pipeline (an empty name gets ${fix.runnerOrganization}'s derived one), `
      + `or deploy it through a connector of ${fix.pipelineOrganization}`;
  }
  if (fix?.kind === 'widen') return ' — widen it with the command below';
  // No fix: the caller is not a runner admin — or is, and the server could not
  // build a command (`testable` says the caller manages this runner).
  if (!r.testable) return ' — an administrator of your organization can widen it, or you can rename the pipeline to a name it covers';
  return ` — widen it by re-running ${DEPLOY_SETUP_COMMAND} in its AWS account with --region (its home region), --regions and --allowed-prefixes listing its current prefixes and this pipeline's`;
}

/** The runner's widening fix — sent only to a runner admin (see {@link prefixMismatchCopy}). */
function widenFix(r: DeployTargetRunnerDto): WidenFix | null {
  return r.prefixFix?.kind === 'widen' ? r.prefixFix : null;
}

/**
 * The last "Check <runner> again": whether the runner answered, whether the
 * targets are re-read meanwhile (the ping reached the runner's endpoint, so a
 * stack update may still be finishing), and why it failed, if it did.
 */
interface CheckOutcome { label: string; answered: boolean; waiting: boolean; failure: string | null }

/** The exact command that widens an own runner's allowlist, where to run it, and why it is a CLI step. */
function WidenPrefixes({ runnerId, runnerLabel, fix }: { runnerId: string; runnerLabel: string; fix: WidenFix }) {
  const current = fix.prefixes.filter((p) => p !== fix.addPrefix);
  return (
    <div className="mt-2 space-y-1 text-sm min-w-0" data-testid={`prefix-fix-${runnerId}`}>
      <p>
        To let <strong>{runnerLabel}</strong> deploy this pipeline, add <code className="break-all">{fix.addPrefix}</code> to its allowlist: run this
        with credentials for {fix.awsAccountId ? <>AWS account <code>{fix.awsAccountId}</code></> : 'its AWS account'} ({fix.region}).
        It is a CLI step because it also updates the connector&apos;s IAM permissions and event forwarding in your AWS account.
      </p>
      <CodeBlock code={fix.command} language="bash" />
      {current.length > 0 && (
        <p className="text-xs text-fg-muted">
          Or rename the pipeline to a name it already covers (starting with {current.map((p, i) => (
            <span key={p}>{i > 0 ? ' or ' : ''}<code className="break-all">{p}</code></span>
          ))}).
        </p>
      )}
    </div>
  );
}

/**
 * Why no eligible runner can deploy, how to turn deploys on (the AWS console
 * for the caller's own runners, else the setup command), and where runners are
 * managed — the deploy panel's and the create review's ("Deploy with") one
 * explanation. Mounted only while no runner can deploy: once "Enable deploys
 * in AWS" is opened it re-reads the targets (`onRecheck`) until one can (then
 * the caller replaces it) or the wait times out ("Check now").
 */
export function NoDeployableRunner({ targets, onRecheck, title = 'No account connector can deploy this pipeline.', children }: {
  targets: Pick<DeployTargetsBaseDto, 'runners' | 'setupCommand'>;
  /** Re-read the targets. */
  onRecheck: () => unknown;
  title?: string;
  /** A closing line of the caller's own (e.g. what Create only does meanwhile). */
  children?: ReactNode;
}) {
  // "Enable deploys in AWS" was opened: re-read until a runner reports deploy:1.
  const [enabling, setEnabling] = useState(false);
  // The last "Check <runner> again". One that reached the runner also re-reads
  // until a runner can deploy (a stack update may still be finishing); a
  // refused one (no permission, rate limit) never reached it, so nothing is waited for.
  const [check, setCheck] = useState<CheckOutcome | null>(null);
  const recheck = useRecheckWhileEnabling(enabling || !!check?.waiting, onRecheck);
  // The setup command only helps a runner that has deploys off
  // (or when there is none). For e.g. a prefix mismatch, deploys are already on:
  // offering `--deploy` again sent operators to re-run a setup that
  // changes nothing — each runner's reason line says what to do instead.
  const setupHelps = targets.runners.length === 0
    || targets.runners.some((r) => !r.reason || r.reason === 'deploy_not_enabled');
  // The caller's own runners with deploys off: turned on in the AWS console, no CLI needed.
  const enableable = targets.runners.filter((r) => r.enableDeploy);
  // A runner admin need not wait for the next health ping: a Test ping stores what the runner reports now.
  const checkable = targets.runners.filter((r) => r.testable && (r.reason === 'prefix_mismatch' || r.reason === 'deploy_not_enabled'));
  const [checking, setChecking] = useState<DeployTargetRunnerDto | null>(null);

  /** The ping's answer: re-read now, and keep re-reading if it reached the runner. */
  const settleCheck = (label: string, result: PipelineRunnerTestResult | undefined) => {
    void onRecheck();
    // Not answering may be a stack update still in progress: the wait goes on either way.
    setCheck(result?.ok
      ? { label, answered: true, waiting: true, failure: null }
      : { label, answered: false, waiting: true, failure: `${label} did not answer the test: ${runnerTestFailureCopy(result?.errorCode)}` });
  };
  const failCheck = (label: string, e: unknown) => {
    const message = runnerWriteErrorMessage(e, `Could not test ${label}`);
    // Empty for an MFA refusal: the shell's own dialog is the message.
    setCheck(message ? { label, answered: false, waiting: false, failure: message } : null);
  };
  const runCheck = async (r: DeployTargetRunnerDto, stepUpToken: string) => {
    try {
      settleCheck(r.label, (await api.testPipelineRunner(r.id, stepUpToken)).data);
    } catch (e) {
      // A token refusal the global step-up dialog took over: it reports the
      // outcome; follow its replay so the wait starts once it is confirmed.
      const followed = continueAfterStepUp<Awaited<ReturnType<typeof api.testPipelineRunner>>>(
        e, (res) => settleCheck(r.label, res.data), (reason) => { if (stepUpReplayFailed(reason)) failCheck(r.label, reason); },
      );
      if (!followed) failCheck(r.label, e);
    }
  };
  return (
    <Callout variant="warning" title={title}>
      {targets.runners.length === 0 ? (
        <p>Your organization has no account connector that serves this pipeline. A connector in your AWS account deploys pipelines into that account once deploys are enabled on it.</p>
      ) : (
        <ul className="list-disc ml-5 space-y-0.5" data-testid="deploy-no-runner-reasons">
          {targets.runners.map((r) => (
            <li key={r.id}>
              <strong>{r.label}</strong>{!r.isOwn && r.ownerOrgName ? ` (shared by ${r.ownerOrgName})` : ''}: {r.reason ? DEPLOY_TARGET_REASON_COPY[r.reason] : 'It cannot deploy this pipeline'}
              {r.reason === 'prefix_mismatch' ? prefixMismatchCopy(r) : ''}.
            </li>
          ))}
        </ul>
      )}
      {enableable.map((r) => (
        <EnableDeploysInAws
          key={r.id} className="mt-2" runnerLabel={r.label} link={r.enableDeploy!}
          waiting={enabling} stopped={recheck.stopped} onCheckNow={recheck.checkNow} onOpened={() => setEnabling(true)}
        />
      ))}
      {targets.runners.map((r) => {
        const fix = widenFix(r);
        return fix && <WidenPrefixes key={r.id} runnerId={r.id} runnerLabel={r.label} fix={fix} />;
      })}
      {checkable.length > 0 && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <span>Changed it in AWS?</span>
            {checkable.map((r) => (
              <Button key={r.id} type="button" size="sm" variant="secondary" className={`max-sm:w-full ${TAP_TARGET}`} onClick={() => { setCheck(null); setChecking(r); }}>
                Check {r.label} again
              </Button>
            ))}
          </div>
          {check?.failure && <p className="mt-1 text-sm text-danger" role="alert" data-testid="runner-check-failed">{check.failure}</p>}
          {/* On the page before any check, so a screen reader announces its text
              when it changes. EnableDeploysInAws says how its own wait goes. */}
          <div role="status" data-testid="runner-recheck-status">
            {check?.waiting && (
              <p className="mt-1 text-sm text-fg-muted">
                {check.answered && `${check.label} answered the test. `}
                {recheck.stopped
                  ? <>Stopped checking after 30 minutes. <button type="button" className="action-link" onClick={recheck.checkNow}>Check now</button></>
                  : 'Checking every 30 seconds until a connector can deploy it (a stack update takes a few minutes).'}
              </p>
            )}
          </div>
        </>
      )}
      {checking && (
        <StepUpModal
          title={`Check ${checking.label} again?`}
          action={`Send a test request to the account connector ${checking.label}`}
          details={<p>The platform sends the connector a signed ping now and stores what it reports (its allowed pipelines, regions and whether deploys are on), then checks again.</p>}
          onConfirmed={(stepUpToken) => runCheck(checking, stepUpToken)}
          onClose={() => setChecking(null)}
        />
      )}
      {setupHelps && (
        <>
          <p className="mt-2">{enableable.length > 0 ? 'Or turn deploys on' : 'Turn deploys on for a connector'} by re-running its setup in the connector&apos;s AWS account:</p>
          <CodeBlock code={targets.setupCommand || DEPLOY_SETUP_COMMAND} language="bash" />
        </>
      )}
      {children}
      <p className="mt-1"><Link href={ACCOUNT_CONNECTORS_HREF} className="action-link">Manage account connectors</Link></p>
    </Callout>
  );
}
