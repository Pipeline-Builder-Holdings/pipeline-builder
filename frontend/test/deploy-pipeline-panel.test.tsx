// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * DeployPipelinePanel — deploying a never-deployed pipeline through an account
 * connector (GET …/deploy-targets, POST …/deploys behind step-up, then
 * GET …/deploys/:requestId until it settles):
 *  - none deployable: why (each eligible runner's reason) + the setup command
 *    and a link to Account connectors;
 *  - exactly one: pre-selected, one button "Deploy to <label> (<region>)" and
 *    the step-up dialog;
 *  - several: a dropdown of the runners, the non-deployable ones disabled with
 *    their reason, "shared by <org>", and a region select when the runner
 *    allows several;
 *  - progress: stage steps and Cancel; failure: the code's copy, next steps,
 *    the build's log location, Retry / Change connector when retryable;
 *  - resume: the latest deploy on mount, the targets' activeRequestId, and a
 *    DEPLOY_IN_PROGRESS refusal's requestId.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { DEPLOY_SETUP_COMMAND } from '@pipeline-builder/api-core/pipeline-runners';
import { ApiError, MfaRequiredError, StepUpRequiredError } from '../src/lib/api/errors';
import { ACCOUNT_CONNECTORS_HREF } from '../src/lib/pipeline-runners';
import { DEPLOY_ERROR_COPY } from '../src/lib/pipeline-deploys';
import { at } from './helpers/at';
import { ENABLE_DEPLOY_RECHECK_LIMIT_MS, ENABLE_DEPLOY_RECHECK_MS } from '../src/components/pipeline/EnableDeploysInAws';

jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, onClose, title }: { onConfirmed: (t: string) => Promise<void> | void; onClose: () => void; title?: string }) => (
    <div data-testid="stepup-modal">
      <h2>{title}</h2>
      <button type="button" onClick={async () => { await onConfirmed('tok'); onClose(); }}>Confirm step-up</button>
      <button type="button" onClick={onClose}>Cancel step-up</button>
    </div>
  ),
}));

// The session's assurance: deploying needs 2 (MFA); a test lowers it.
let mockAal: 1 | 2 | null = 2;
jest.mock('@/hooks/useSessionAssurance', () => ({ __esModule: true, useSessionAssurance: () => mockAal }));

const api = {
  getDeployTargets: jest.fn<AnyFn>(),
  startPipelineDeploy: jest.fn<AnyFn>(),
  getPipelineDeploy: jest.fn<AnyFn>(),
  getLatestPipelineDeploy: jest.fn<AnyFn>(),
  cancelPipelineDeploy: jest.fn<AnyFn>(),
  getPipelineById: jest.fn<AnyFn>(),
  testPipelineRunner: jest.fn<AnyFn>(),
  getSourceOptions: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import { DeployPipelinePanel } from '../src/components/pipeline/DeployPipelinePanel';

const runner = (over: Record<string, unknown> = {}) => ({
  id: 'r1', label: 'prod', isOwn: true, ownerOrgName: null, regions: ['us-east-1'], deployable: true, reason: null, enableDeploy: null, prefixFix: null, testable: false, isDefault: false, ...over,
});
/** The server's targets; with one deployable runner and no `preferred` given, it is the preferred one (as the server answers). */
const targets = (runners: Array<ReturnType<typeof runner>>, over: Record<string, unknown> = {}) => {
  const deployable = runners.filter((r) => r.deployable);
  const preferred = deployable.length === 1 ? { runnerId: deployable[0]!.id, region: null, via: 'only_usable' } : null;
  return {
    success: true,
    data: {
      pipelineId: 'p1', available: true, unavailableReason: null, alreadyDeployed: false, activeRequestId: null, runners,
      preferred, defaultSkipped: null, setupCommand: DEPLOY_SETUP_COMMAND, ...over,
    },
  };
};
const deploy = (over: Record<string, unknown> = {}) => ({
  requestId: 'd1', pipelineId: 'p1', status: 'queued', stage: 'queued', runnerId: 'r1', runnerLabel: 'prod', region: 'us-east-1',
  errorCode: null, failureClass: null, retryable: false, requestedAt: new Date().toISOString(), acceptedAt: null, finishedAt: null,
  deadlineAt: null, logHint: null, ...over,
});
const QUEUED = { success: true, data: { requestId: 'd1', status: 'queued', runnerLabel: 'prod', region: 'us-east-1', reused: false } };

beforeEach(() => {
  mockAal = 2;
  for (const fn of Object.values(api)) fn.mockReset();
  api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: null });
  api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'delivering' }) });
  api.startPipelineDeploy.mockResolvedValue(QUEUED);
  api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } } } } } } });
  api.cancelPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'cancelled', errorCode: 'DEPLOY_CANCELLED', failureClass: 'cancelled', retryable: true }) });
});
afterEach(() => { jest.useRealTimers(); });

/**
 * Deploying runs behind an MFA-grade session (the route requires assurance 2):
 * below it the panel says so up front, with the way to set it up — never a
 * password step-up that the server then refuses.
 */
describe('below MFA', () => {
  it('shows "Deploying needs MFA" instead of Deploy (the runner choice stays)', async () => {
    mockAal = 1;
    api.getDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })], { preferred: { runnerId: 'r1', region: 'us-east-1', via: 'org_default' } }));
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByText(/Deploying needs MFA/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /set it up/i })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /account connector/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deploy to/ })).not.toBeInTheDocument();
  });

  it('a failed deploy offers no Retry below MFA — the explanation and Change connector stay', async () => {
    mockAal = 1;
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', stage: 'deploying', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    const failure = await screen.findByTestId('deploy-failure');
    expect(within(failure).getByText(/Deploying needs MFA/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
  });

  it('Create and deploy\'s autoStart opens no step-up below MFA', async () => {
    mockAal = 1;
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} />);
    expect(await screen.findByText(/Deploying needs MFA/)).toBeInTheDocument();
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
  });
});

describe('no deployable runner', () => {
  it('no runner at all: says why, shows the setup command and links to Account connectors', async () => {
    api.getDeployTargets.mockResolvedValue(targets([]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByText(/No account connector can deploy this pipeline/)).toBeInTheDocument();
    expect(screen.getByText(/has no account connector/i)).toBeInTheDocument();
    expect(screen.getByText(DEPLOY_SETUP_COMMAND)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage account connectors' })).toHaveAttribute('href', ACCOUNT_CONNECTORS_HREF);
    expect(screen.queryByRole('button', { name: /^Deploy/ })).not.toBeInTheDocument();
  });

  it('eligible runners that cannot deploy: each is listed with its reason', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ deployable: false, reason: 'deploy_not_enabled' }),
      runner({ id: 'r2', label: 'staging', deployable: false, reason: 'prefix_mismatch' }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const why = await screen.findByTestId('deploy-no-runner-reasons');
    expect(within(why).getByText(/prod/)).toBeInTheDocument();
    expect(why).toHaveTextContent(/deploys are not enabled/i);
    expect(why).toHaveTextContent(/staging/);
    expect(why).toHaveTextContent(/allowlist does not cover/i);
    // One runner has deploys off, so the setup command still helps.
    expect(screen.getByText(/Turn deploys on for a connector/)).toBeInTheDocument();
  });

  it('only a prefix mismatch on an own runner (a runner admin): no "turn deploys on" command; the exact widening command, the account to run it in, and why it is a CLI step', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const why = await screen.findByTestId('deploy-no-runner-reasons');
    expect(why).toHaveTextContent(/allowlist does not cover this pipeline/i);
    expect(why).not.toHaveTextContent(/set the pipeline's organization|--pipeline-prefix|</);
    const fix = screen.getByTestId('prefix-fix-r1');
    expect(within(fix).getByText(WIDEN.command)).toBeInTheDocument();
    expect(fix).toHaveTextContent('123456789012');
    expect(fix).toHaveTextContent(/IAM permissions and event forwarding/);
    // The other way: a name the allowlist already covers (the organization itself is fixed).
    expect(fix).toHaveTextContent(/rename the pipeline/i);
    expect(fix).toHaveTextContent('acme-shop');
    expect(screen.queryByText(/Turn deploys on for a connector/)).not.toBeInTheDocument();
  });

  it('a parent\'s runner with a prefix mismatch: its owner must widen it — no command', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ isOwn: false, ownerOrgName: 'Acme Corp', deployable: false, reason: 'prefix_mismatch' }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const why = await screen.findByTestId('deploy-no-runner-reasons');
    expect(why).toHaveTextContent(/only its owner, Acme Corp, can widen it/);
    expect(screen.queryByText(/--allowed-prefixes/)).not.toBeInTheDocument();
  });

  it('a pipeline named like another organization\'s: no widening offered, says whose runner it is', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: { kind: 'other_organization', pipelineOrganization: 'globex', runnerOrganization: 'acme' } }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const why = await screen.findByTestId('deploy-no-runner-reasons');
    expect(why).toHaveTextContent(/belongs to acme and can't be widened to another organization's pipelines/);
    expect(why).toHaveTextContent(/globex/);
    expect(screen.queryByText(/--allowed-prefixes/)).not.toBeInTheDocument();
  });

  it('runners unavailable on the platform: says so', async () => {
    api.getDeployTargets.mockResolvedValue(targets([], { available: false, unavailableReason: 'paused' }));
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByText(/Pipeline runs are paused/)).toBeInTheDocument();
  });
});

describe('exactly one deployable runner', () => {
  it('is pre-selected: one click, step-up, and the deploy is queued and followed', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'offline', deployable: false, reason: 'unhealthy' })], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    expect(screen.queryByRole('combobox', { name: /account connector/i })).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(api.startPipelineDeploy).toHaveBeenCalledWith('p1', { runnerId: 'r1', region: 'us-east-1' }, 'tok'));
    expect(await screen.findByTestId('deploy-progress')).toHaveTextContent(/prod/);
    expect(screen.getByTestId('deploy-stage-steps')).toBeInTheDocument();
  });

  it('a runner with several regions asks for the region', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ regions: ['us-east-1', 'eu-west-1'] })], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const region = await screen.findByRole('combobox', { name: /region/i });
    fireEvent.change(region, { target: { value: 'eu-west-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deploy to prod (eu-west-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(api.startPipelineDeploy).toHaveBeenCalledWith('p1', { runnerId: 'r1', region: 'eu-west-1' }, 'tok'));
  });
});

describe('several runners', () => {
  it('a dropdown: non-deployable disabled with its reason, a shared one names its org', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner(),
      runner({ id: 'r2', label: 'parent-prod', isOwn: false, ownerOrgName: 'Acme', regions: ['eu-west-1'] }),
      runner({ id: 'r3', label: 'old', deployable: false, reason: 'unhealthy' }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const select = await screen.findByRole('combobox', { name: /account connector/i });
    const options = within(select).getAllByRole('option') as HTMLOptionElement[];
    const old = options.find((o) => o.textContent?.includes('old'));
    expect(old?.disabled).toBe(true);
    expect(old?.textContent).toMatch(/not answering/i);
    expect(options.find((o) => o.textContent?.includes('parent-prod'))?.textContent).toMatch(/shared by Acme/);
    // Nothing is picked for the person when several can deploy.
    expect(screen.queryByRole('button', { name: /^Deploy to/ })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'r2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deploy to parent-prod (eu-west-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(api.startPipelineDeploy).toHaveBeenCalledWith('p1', { runnerId: 'r2', region: 'eu-west-1' }, 'tok'));
  });

  it('each runner reads "name — account · home region", as Deploy with lists it', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ awsAccountId: '111111111111', awsHomeRegion: 'us-east-1' }),
      runner({ id: 'r2', label: 'dr', awsAccountId: '222222222222', awsHomeRegion: 'us-west-2' }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const select = await screen.findByRole('combobox', { name: /account connector/i });
    const texts = (within(select).getAllByRole('option') as HTMLOptionElement[]).map((o) => o.textContent);
    expect(texts).toContain('prod — 111111111111 · us-east-1');
    expect(texts).toContain('dr — 222222222222 · us-west-2');
  });

  it('a refusal shows its copy, and DEPLOY_IN_PROGRESS follows the deploy already running', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.startPipelineDeploy.mockRejectedValueOnce(new ApiError('rate', 429, 'DEPLOY_RATE_LIMITED'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    expect(await screen.findByText(/Too many deploys/i)).toBeInTheDocument();

    jest.useFakeTimers();
    api.startPipelineDeploy.mockRejectedValueOnce(new ApiError('busy', 409, 'DEPLOY_IN_PROGRESS', { requestId: 'd9' }));
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ requestId: 'd9', status: 'deploying', stage: 'deploying' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(api.getPipelineDeploy).toHaveBeenCalledWith('p1', 'd9', expect.anything());
  });

  it('a deploy refused while the connector upgrades says to deploy again once the upgrade finishes', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.startPipelineDeploy.mockRejectedValueOnce(new ApiError('upgrading', 409, 'RUNNER_UPGRADING'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    expect(await screen.findByText(/This account connector is upgrading\..*Deploy again once the upgrade is done\./)).toBeInTheDocument();
  });
});

describe('progress, cancel, failure, resume', () => {
  it('resumes the latest active deploy: stage steps, and Cancel', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' }, activeRequestId: 'd1' }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'synthesizing', acceptedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 7_200_000).toISOString() }) });
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'synthesizing' }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    const steps = await screen.findByTestId('deploy-stage-steps');
    expect(within(steps).getByText(/Synthesizing/).closest('li')).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByRole('button', { name: /Cancel deploy/ }));
    await waitFor(() => expect(api.cancelPipelineDeploy).toHaveBeenCalledWith('p1', 'd1'));
  });

  it('a retryable failure: its copy, next steps, where the logs are, Retry and Change connector', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({
      status: 'failed', stage: 'deploying', errorCode: 'CFN_DEPLOY_FAILED', failureClass: 'cloudformation', retryable: true,
      logHint: { project: 'pipeline-builder-runner-deploy-r1', logGroup: '/aws/codebuild/pipeline-builder-runner-deploy-r1', buildId: 'pipeline-builder-runner-deploy-r1:abc' },
    }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    const failure = await screen.findByTestId('deploy-failure');
    expect(failure).toHaveTextContent(DEPLOY_ERROR_COPY.CFN_DEPLOY_FAILED.title);
    expect(failure).toHaveTextContent(at(DEPLOY_ERROR_COPY.CFN_DEPLOY_FAILED.nextSteps, 0));
    expect(failure).toHaveTextContent('/aws/codebuild/pipeline-builder-runner-deploy-r1');
    expect(failure).toHaveTextContent('pipeline-builder-runner-deploy-r1:abc');
    expect(failure).toHaveTextContent(/CloudWatch in the connector's AWS account/);
    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(api.startPipelineDeploy).toHaveBeenCalledWith('p1', { runnerId: 'r1', region: 'us-east-1' }, 'tok'));
  });

  it('Change connector returns to the connector choice', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Change connector/ }));
    expect(await screen.findByRole('combobox', { name: /account connector/i })).toBeInTheDocument();
  });

  it.each(['SOURCE_CONNECTION_WRONG_ACCOUNT', 'SOURCE_CONNECTION_NOT_AVAILABLE', 'GITHUB_TOKEN_MISSING'])('a %s failure links to the pipeline\'s source, not the runners', async (errorCode) => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', errorCode, failureClass: 'definition', retryable: false }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    const failure = await screen.findByTestId('deploy-failure');
    expect(within(failure).getByRole('link', { name: 'Change the source connection' })).toHaveAttribute('href', '/dashboard/pipelines/p1?edit=source');
    expect(within(failure).queryByRole('link', { name: 'Open the connector in Account connectors' })).not.toBeInTheDocument();
  });

  it('a preselect (the create form\'s "Deploy with") outranks the server\'s preferred runner and region — when it can still deploy', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ regions: ['us-east-1', 'eu-west-1'] }), runner({ id: 'r2', label: 'dr', regions: ['us-west-2', 'eu-west-1'] })], { preferred: { runnerId: 'r1', region: 'us-east-1', via: 'org_default' } }));
    render(<DeployPipelinePanel pipelineId="p1" preselect={{ runnerId: 'r2', region: 'eu-west-1' }} />);
    expect(await screen.findByRole('combobox', { name: /account connector/i })).toHaveValue('r2');
    expect(screen.getByRole('combobox', { name: /region/i })).toHaveValue('eu-west-1');
    expect(api.startPipelineDeploy).not.toHaveBeenCalled();
  });

  it('a preselected runner that can no longer deploy falls back to the server\'s choice', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr', deployable: false, reason: 'unhealthy' })], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<DeployPipelinePanel pipelineId="p1" preselect={{ runnerId: 'r2', region: 'us-east-1' }} />);
    expect(await screen.findByRole('button', { name: /^Deploy/ })).toBeEnabled();
    expect(screen.queryByRole('combobox', { name: /account connector/i })).toBeNull();
  });

  it('a non-retryable failure offers no Retry', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', errorCode: 'STACK_OWNED_BY_OTHER_PIPELINE', failureClass: 'definition', retryable: false }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByTestId('deploy-failure')).toHaveTextContent(DEPLOY_ERROR_COPY.STACK_OWNED_BY_OTHER_PIPELINE.title);
    expect(screen.queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
  });

  it('a deployed pipeline reports it once', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deployed', stage: 'done' }) });
    const onDeployed = jest.fn<AnyFn>();
    render(<DeployPipelinePanel pipelineId="p1" onDeployed={onDeployed} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(await screen.findByText(/Deployed to prod \(us-east-1\)/)).toBeInTheDocument();
    expect(onDeployed).toHaveBeenCalledTimes(1);
  });

  it('the deployed callout links to the pipeline\'s Runs tab and says how it runs (its source trigger)', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deployed', stage: 'done' }) });
    const { unmount } = render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByRole('link', { name: /See its runs/ })).toHaveAttribute('href', '/dashboard/pipelines/p1?tab=runs');
    expect(await screen.findByText(/runs on every push to main/)).toBeInTheDocument();
    unmount();
    api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', trigger: 'NONE' } } } } } } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByText(/runs only when you start it/)).toBeInTheDocument();
  });
});

describe('the Deployed callout: DORA lead time for a GitHub repository', () => {
  const deployed = () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deployed', stage: 'done' }) });
  };
  const SECRET = /store a GitHub token at pipeline-builder\/org-42\/github-token in this AWS account/;
  /** The deploying runner's answer: whether the org's GitHub token secret is in its account. */
  const tokenInAccount = (stored: boolean) => api.getSourceOptions.mockResolvedValue({
    success: true,
    data: {
      available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: '123456789012', connections: [], truncated: false,
      lastUsedConnectionArn: null, defaultSkipped: null,
      githubToken: stored ? { secretName: 'pipeline-builder/org-42/github-token', scope: 'org', lastChangedDate: '2026-08-19T23:29:48Z' } : null,
    },
  });

  it('a GitHub source (the create flow names the provider of a CodeConnections source) names the org\'s token secret and links the DORA topic', async () => {
    deployed();
    tokenInAccount(false);
    api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', orgId: 'org-42', props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', trigger: 'AUTO' } } } } } } });
    const { unmount } = render(<DeployPipelinePanel pipelineId="p1" sourceProvider="github" />);
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /DORA metrics/ })).toHaveAttribute('href', '/dashboard/help#topic-dora-metrics');
    // The command that stores it, for the deploy's region (api-core's GITHUB_TOKEN_STORE_COMMAND).
    expect(screen.getByText('pipeline-manager infra store-github-token --region us-east-1')).toBeInTheDocument();
    unmount();
    // A `github` source type is GitHub whatever the opener knows.
    api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', orgId: 'org-42', props: { synth: { source: { type: 'github', options: { repo: 'acme/web' } } } } } } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
  });

  it('is not shown when the token is already in the account (QA 2026-12-07), and asks the deploying runner', async () => {
    deployed();
    tokenInAccount(true);
    api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', orgId: 'org-42', props: { synth: { source: { type: 'codestar', options: { repo: 'kgumbs/ciflex-samples2', trigger: 'AUTO' } } } } } } });
    render(<DeployPipelinePanel pipelineId="p1" sourceProvider="github" />);
    expect(await screen.findByText(/runs on every push/)).toBeInTheDocument();
    await waitFor(() => expect(api.getSourceOptions).toHaveBeenCalledWith(
      { gitUrl: 'https://github.com/kgumbs/ciflex-samples2', runnerId: 'r1', region: 'us-east-1' }, expect.anything(),
    ));
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(screen.queryByText(/store-github-token/)).not.toBeInTheDocument();
  });

  it('says nothing about the token when the runner can\'t be asked', async () => {
    deployed();
    api.getSourceOptions.mockRejectedValue(new Error('runner unreachable'));
    api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', orgId: 'org-42', props: { synth: { source: { type: 'github', options: { repo: 'acme/web' } } } } } } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByText(/See its runs/)).toBeInTheDocument();
    await waitFor(() => expect(api.getSourceOptions).toHaveBeenCalled());
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  });

  it.each(['gitlab', 'bitbucket'])('is not shown for a %s repository', async (provider) => {
    deployed();
    api.getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { id: 'p1', orgId: 'org-42', props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', trigger: 'AUTO' } } } } } } });
    render(<DeployPipelinePanel pipelineId="p1" sourceProvider={provider} />);
    expect(await screen.findByText(/runs on every push/)).toBeInTheDocument();
    expect(screen.queryByText(/github-token/)).not.toBeInTheDocument();
  });
});

describe('round 7 regressions', () => {
  it('Change connector after a resumed active deploy fails does not re-follow the targets\' stale activeRequestId', async () => {
    jest.useFakeTimers();
    api.getDeployTargets
      .mockResolvedValueOnce(targets([runner(), runner({ id: 'r2', label: 'dr' })], { activeRequestId: 'd1' }))
      .mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', stage: 'deploying', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(screen.getByTestId('deploy-failure')).toBeInTheDocument();
    const reads = api.getPipelineDeploy.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Change connector/ }));
    await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
    expect(screen.queryByTestId('deploy-failure')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /account connector/i })).toBeInTheDocument();
    expect(api.getPipelineDeploy.mock.calls.length).toBe(reads);
  });

  it('a Retry after a resumed deploy fails follows the NEW deploy, not the stale activeRequestId', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()], { activeRequestId: 'd1' }));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.getPipelineDeploy.mockImplementation(async (_p: unknown, id: unknown) => ({
      success: true,
      data: id === 'd1'
        ? deploy({ status: 'failed', stage: 'deploying', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true })
        : deploy({ requestId: 'd2', status: 'deploying', stage: 'synthesizing' }),
    }));
    api.startPipelineDeploy.mockResolvedValue({ success: true, data: { ...QUEUED.data, requestId: 'd2' } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    const d1Reads = api.getPipelineDeploy.mock.calls.filter((c) => c[1] === 'd1').length;
    await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
    expect(api.getPipelineDeploy.mock.calls.filter((c) => c[1] === 'd1').length).toBe(d1Reads);
    expect(api.getPipelineDeploy).toHaveBeenCalledWith('p1', 'd2', expect.anything());
    expect(screen.getByTestId('deploy-progress')).toBeInTheDocument();
  });

  it('a refused progress read says the read failed, not that the deploy passed its deadline', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.getPipelineDeploy.mockRejectedValue(new ApiError('You no longer have access to this pipeline.', 403, 'FORBIDDEN'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    const progress = screen.getByTestId('deploy-progress');
    expect(progress).toHaveTextContent(/You no longer have access to this pipeline/);
    expect(progress).not.toHaveTextContent(/deadline/);
  });

  it('a non-runner refusal of the start (compliance) shows the server\'s message, not runner copy', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.startPipelineDeploy.mockRejectedValueOnce(new ApiError('Deploy blocked by compliance rules', 403, 'COMPLIANCE_VIOLATION'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    expect(await screen.findByText(/Deploy blocked by compliance rules/)).toBeInTheDocument();
    expect(screen.queryByText(/account connector could not complete/)).not.toBeInTheDocument();
  });

  it('a failed cancel says the cancel failed, and its error does not carry into the next deploy', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.cancelPipelineDeploy.mockRejectedValueOnce({});
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    fireEvent.click(screen.getByRole('button', { name: /Cancel deploy/ }));
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.getByTestId('deploy-progress')).toHaveTextContent(/Could not cancel the deploy/);
    // The deploy fails anyway; a new one is started: the old cancel error is gone.
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true }) });
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    api.startPipelineDeploy.mockResolvedValue({ success: true, data: { ...QUEUED.data, requestId: 'd2' } });
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ requestId: 'd2', status: 'deploying', stage: 'deploying' }) });
    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.getByTestId('deploy-progress')).not.toHaveTextContent(/Could not cancel/);
  });
});

describe('round 8 regressions', () => {
  it('a Retry refused with DEPLOY_IN_PROGRESS stops showing the old failure (and its Retry) while the running deploy loads', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'failed', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true }) });
    api.startPipelineDeploy.mockRejectedValueOnce(new ApiError('busy', 409, 'DEPLOY_IN_PROGRESS', { requestId: 'd9' }));
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ requestId: 'd9', status: 'deploying', stage: 'deploying' }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.queryByTestId('deploy-failure')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(screen.getByTestId('deploy-progress')).toBeInTheDocument();
  });

  it('a followed deploy whose first read is refused says so (it is not shown as the runner choice)', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.startPipelineDeploy.mockRejectedValueOnce(new ApiError('busy', 409, 'DEPLOY_IN_PROGRESS', { requestId: 'd9' }));
    api.getPipelineDeploy.mockRejectedValue(new ApiError('Deploy not found.', 404, 'NOT_FOUND'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(screen.getByTestId('deploy-pipeline-panel')).toHaveTextContent(/Could not read this deploy's progress: Deploy not found\./);
  });

  it('an accepted cancel shows its answer at once, and a running deploy says the cancel was requested', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.cancelPipelineDeploy.mockResolvedValueOnce({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    fireEvent.click(screen.getByRole('button', { name: /Cancel deploy/ }));
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.getByTestId('deploy-progress')).toHaveTextContent(/Cancel requested/);
    expect(screen.getByRole('button', { name: /Cancel deploy/ })).toBeDisabled();

  });

  it('a slow cancel answer for a deploy that already ended does not pull the panel off the NEW deploy a Retry started', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'deploying' }) });
    api.getPipelineDeploy.mockImplementation(async (_p: unknown, id: unknown) => ({
      success: true,
      data: id === 'd1'
        ? deploy({ status: 'failed', stage: 'deploying', errorCode: 'DEPLOY_TIMED_OUT', failureClass: 'timeout', retryable: true })
        : deploy({ requestId: 'd2', status: 'deploying', stage: 'synthesizing' }),
    }));
    let answerCancel: (v: unknown) => void = () => {};
    api.cancelPipelineDeploy.mockImplementationOnce(() => new Promise((resolve) => { answerCancel = resolve; }));
    api.startPipelineDeploy.mockResolvedValue({ success: true, data: { ...QUEUED.data, requestId: 'd2' } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    // Cancel d1; its answer is slow. Meanwhile d1 fails on its own and the person retries.
    fireEvent.click(screen.getByRole('button', { name: /Cancel deploy/ }));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(screen.getByTestId('deploy-progress')).toBeInTheDocument();
    // The cancel answer for d1 lands now.
    await act(async () => { answerCancel({ success: true, data: deploy({ status: 'cancelled', errorCode: 'DEPLOY_CANCELLED', failureClass: 'cancelled', retryable: true }) }); });
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.getByTestId('deploy-progress')).toBeInTheDocument();
    expect(screen.queryByTestId('deploy-failure')).not.toBeInTheDocument();
    // …and d2 is still the one being read.
    const d2Reads = api.getPipelineDeploy.mock.calls.filter((c) => c[1] === 'd2').length;
    await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
    expect(api.getPipelineDeploy.mock.calls.filter((c) => c[1] === 'd2').length).toBeGreaterThan(d2Reads);
  });

  it('a queued deploy cancelled by the answer is shown cancelled without waiting for the next read', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    api.getLatestPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'queued' }) });
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'queued' }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    fireEvent.click(screen.getByRole('button', { name: /Cancel deploy/ }));
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    expect(screen.getByTestId('deploy-failure')).toBeInTheDocument();
  });

  it('a step-up replay of the start refused with DEPLOY_IN_PROGRESS follows the running deploy', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner()]));
    const refusal = new StepUpRequiredError('step up', 'STEP_UP_REQUIRED');
    const replay = Promise.reject(new ApiError('busy', 409, 'DEPLOY_IN_PROGRESS', { requestId: 'd9' }));
    replay.catch(() => undefined);
    refusal.attachResume(replay);
    api.startPipelineDeploy.mockRejectedValueOnce(refusal);
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ requestId: 'd9', status: 'deploying', stage: 'deploying' }) });
    render(<DeployPipelinePanel pipelineId="p1" />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Deploy to prod (us-east-1)' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
    expect(api.getPipelineDeploy).toHaveBeenCalledWith('p1', 'd9', expect.anything());
    expect(screen.getByTestId('deploy-progress')).toBeInTheDocument();
  });
});

const WIDEN = {
  kind: 'widen', addPrefix: 'acme-', prefixes: ['acme-shop', 'acme-'], awsAccountId: '123456789012', region: 'us-east-1',
  command: 'pipeline-manager infra setup-account --deploy --region us-east-1 --account r1 --allowed-prefixes acme-shop,acme-',
};

const ENABLE = {
  consoleUrl: 'https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/update/template?stackId=pipeline-builder-runner-r1',
  stackName: 'pipeline-builder-runner-r1', region: 'us-east-1',
  parameters: { EnableDeploy: 'true', RegistryPullHost: 'pb.example.com', RegistryCredentialSecretName: 'pipeline-builder/o/registry-push' },
  registrySecretName: 'pipeline-builder/o/registry-push', bootstrapRegions: ['us-east-1'],
};

describe('turning deploys on without the CLI', () => {
  it('an own runner with deploys off offers "Enable deploys in AWS"; once opened, the targets are re-read until it can deploy', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'deploy_not_enabled', enableDeploy: ENABLE })]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const link = await screen.findByRole('link', { name: /Enable deploys in AWS for prod/ });
    expect(link).toHaveAttribute('href', ENABLE.consoleUrl);
    expect(screen.getByTestId('enable-deploy-checklist')).toHaveTextContent('pipeline-builder/o/registry-push');
    fireEvent.click(link);
    expect(api.getDeployTargets).toHaveBeenCalledTimes(1);
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    await act(async () => { jest.advanceTimersByTime(ENABLE_DEPLOY_RECHECK_MS); });
    expect(api.getDeployTargets).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' })).toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime(ENABLE_DEPLOY_RECHECK_MS * 3); });
    expect(api.getDeployTargets).toHaveBeenCalledTimes(2);
  });

  it('stops re-reading after 30 minutes and offers "Check now" (which reads again and resumes the wait)', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'deploy_not_enabled', enableDeploy: ENABLE })]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('link', { name: /Enable deploys in AWS for prod/ }));
    for (let t = 0; t < ENABLE_DEPLOY_RECHECK_LIMIT_MS; t += ENABLE_DEPLOY_RECHECK_MS) {
      await act(async () => { await jest.advanceTimersByTimeAsync(ENABLE_DEPLOY_RECHECK_MS); });
    }
    const reads = api.getDeployTargets.mock.calls.length;
    expect(reads).toBe(1 + ENABLE_DEPLOY_RECHECK_LIMIT_MS / ENABLE_DEPLOY_RECHECK_MS);
    await act(async () => { await jest.advanceTimersByTimeAsync(ENABLE_DEPLOY_RECHECK_MS * 4); });
    expect(api.getDeployTargets).toHaveBeenCalledTimes(reads);
    expect(screen.getByTestId('enable-deploy-stopped')).toHaveTextContent(/stopped checking/i);
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(api.getDeployTargets).toHaveBeenCalledTimes(reads + 1);
    await act(async () => { await jest.advanceTimersByTimeAsync(ENABLE_DEPLOY_RECHECK_MS); });
    expect(api.getDeployTargets).toHaveBeenCalledTimes(reads + 2);
  });

  it('"Check again" (a runner admin): a signed test ping refreshes what the runner reports, then the targets are re-read', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true })]));
    api.testPipelineRunner.mockResolvedValue({ success: true, data: { ok: true, outcome: 'pong' } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(api.testPipelineRunner).toHaveBeenCalledWith('r1', 'tok'));
    expect(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' })).toBeInTheDocument();
  });

  it('"Check again" whose ping fails says why', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'deploy_not_enabled', testable: true })]));
    api.testPipelineRunner.mockResolvedValue({ success: true, data: { ok: false, errorCode: 'timeout' } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    expect(await screen.findByTestId('runner-check-failed')).toHaveTextContent(/prod did not answer/);
    // It keeps checking (a stack update may still be finishing), and says so.
    expect(screen.getByTestId('runner-recheck-status')).toHaveTextContent(/Checking every 30 seconds/);
  });

  it('no "Check again" for a runner the caller may not test (not a runner admin, or not their own)', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: false }),
      runner({ id: 'r2', label: 'parent', isOwn: false, ownerOrgName: 'Acme', deployable: false, reason: 'deploy_not_enabled' }),
    ]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    await screen.findByTestId('deploy-no-runner-reasons');
    expect(screen.queryByRole('button', { name: /Check .* again/ })).not.toBeInTheDocument();
  });

  it('"Check again" whose ping answers: the live status line names the runner that answered and says the wait goes on', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true })]));
    api.testPipelineRunner.mockResolvedValue({ success: true, data: { ok: true, outcome: 'pong' } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    // The polite live region is on the page before the check, so its text is announced when it changes.
    const status = screen.getByTestId('runner-recheck-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent('');
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(status).toHaveTextContent(/prod answered the test.*Checking every 30 seconds/));
    expect(screen.queryByTestId('runner-check-failed')).not.toBeInTheDocument();
  });

  it('"Check again" refused (no permission, rate limit): says why, and does not claim to keep checking', async () => {
    jest.useFakeTimers();
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true })]));
    api.testPipelineRunner.mockRejectedValue(new ApiError('You do not have permission to do that', 403, 'FORBIDDEN'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    await act(async () => { fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up')); });
    expect(await screen.findByTestId('runner-check-failed')).toHaveTextContent('You do not have permission to do that');
    expect(screen.getByTestId('runner-recheck-status')).not.toHaveTextContent(/Checking every/);
    const reads = api.getDeployTargets.mock.calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(ENABLE_DEPLOY_RECHECK_MS * 3); });
    expect(api.getDeployTargets).toHaveBeenCalledTimes(reads);
  });

  it('"Check again" refused with a runner code reads that code\'s copy', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true })]));
    api.testPipelineRunner.mockRejectedValue(new ApiError('runner revoked', 409, 'RUNNER_REVOKED'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    expect(await screen.findByTestId('runner-check-failed')).toHaveTextContent('The account connector was revoked.');
  });

  it('"Check again" refused for MFA: the shell\'s dialog says so — no second error here', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true })]));
    api.testPipelineRunner.mockRejectedValue(new MfaRequiredError('Two-factor authentication required', 'MFA_REQUIRED'));
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    await act(async () => { fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up')); });
    await waitFor(() => expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument());
    expect(screen.queryByTestId('runner-check-failed')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: /Two-factor/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Two-factor authentication required/)).not.toBeInTheDocument();
  });

  it('"Check again" whose token the global step-up dialog re-prompts for: no error, and the replayed ping is followed', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true })]));
    const refusal = new StepUpRequiredError('Step-up required', 'STEP_UP_REQUIRED');
    refusal.attachResume(Promise.resolve({ success: true, data: { ok: true, outcome: 'pong' } }));
    api.testPipelineRunner.mockRejectedValue(refusal);
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    const reads = api.getDeployTargets.mock.calls.length;
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(screen.getByTestId('runner-recheck-status')).toHaveTextContent(/prod answered the test/));
    expect(api.getDeployTargets.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.queryByTestId('runner-check-failed')).not.toBeInTheDocument();
  });

  it('"Check again" on one runner does not tell the other runner\'s console card it is waiting for deploys', async () => {
    api.getDeployTargets.mockResolvedValue(targets([
      runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: true }),
      runner({ id: 'r2', label: 'staging', deployable: false, reason: 'deploy_not_enabled', enableDeploy: ENABLE, testable: true }),
    ]));
    api.testPipelineRunner.mockResolvedValue({ success: true, data: { ok: true, outcome: 'pong' } });
    render(<DeployPipelinePanel pipelineId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check prod again' }));
    fireEvent.click(within(screen.getByTestId('stepup-modal')).getByText('Confirm step-up'));
    await waitFor(() => expect(screen.getByTestId('runner-recheck-status')).toHaveTextContent(/prod answered the test/));
    expect(screen.queryByTestId('enable-deploy-waiting')).not.toBeInTheDocument();
  });

  it('an own runner the caller may not manage: no widening command (setup-account needs a runner admin), who can widen it instead', async () => {
    // The server sends a widening fix only to a runner admin: a non-admin gets none.
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: null, testable: false })]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const why = await screen.findByTestId('deploy-no-runner-reasons');
    expect(why).toHaveTextContent(/an administrator of your organization can widen it/);
    expect(screen.queryByTestId('prefix-fix-r1')).not.toBeInTheDocument();
    expect(screen.queryByText(/--allowed-prefixes/)).not.toBeInTheDocument();
  });

  it('a runner admin whose runner cannot be tested (no function URL yet) still gets the widening command', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'prefix_mismatch', prefixFix: WIDEN, testable: false })]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const why = await screen.findByTestId('deploy-no-runner-reasons');
    expect(why).toHaveTextContent(/widen it with the command below/);
    expect(screen.getByTestId('prefix-fix-r1')).toHaveTextContent(/--allowed-prefixes acme-shop,acme-/);
    expect(screen.queryByRole('button', { name: /Check .* again/ })).not.toBeInTheDocument();
  });

  it('a parent\'s runner with deploys off (no enableDeploy) offers no button', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ isOwn: false, ownerOrgName: 'Acme', deployable: false, reason: 'deploy_not_enabled' })]));
    render(<DeployPipelinePanel pipelineId="p1" />);
    await screen.findByTestId('deploy-no-runner-reasons');
    expect(screen.queryByRole('link', { name: /Enable deploys in AWS/ })).not.toBeInTheDocument();
  });
});

describe('the default and the deployability report', () => {
  it('several deployable: the caller\'s last-used runner is pre-selected', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })], { preferred: { runnerId: 'r2', region: null, via: 'last_used' } }));
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByRole('combobox', { name: /account connector/i })).toHaveValue('r2');
    expect(screen.getByRole('button', { name: 'Deploy to dr (us-east-1)' })).toBeInTheDocument();
  });

  it('the server\'s preferred runner and region are pre-selected (the org default in its home region), flagged as the default', async () => {
    api.getDeployTargets.mockResolvedValue(targets(
      [runner(), runner({ id: 'r2', label: 'dr', regions: ['us-east-1', 'eu-west-1'], isDefault: true })],
      { preferred: { runnerId: 'r2', region: 'eu-west-1', via: 'org_default' } },
    ));
    render(<DeployPipelinePanel pipelineId="p1" />);
    const select = await screen.findByRole('combobox', { name: /account connector/i });
    expect(select).toHaveValue('r2');
    expect(within(select).getByRole('option', { name: 'dr (default)' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /region/i })).toHaveValue('eu-west-1');
  });

  it('says when the org default can\'t deploy it, and why', async () => {
    api.getDeployTargets.mockResolvedValue(targets(
      [runner(), runner({ id: 'r2', label: 'dr', deployable: false, reason: 'unhealthy', isDefault: true })],
      { preferred: { runnerId: 'r1', region: 'us-east-1', via: 'only_usable' }, defaultSkipped: { runnerId: 'r2', label: 'dr', reason: 'unhealthy' } },
    ));
    render(<DeployPipelinePanel pipelineId="p1" />);
    expect(await screen.findByTestId('default-runner-skipped')).toHaveTextContent('dr, your default connector, can\'t deploy it. It is not answering the platform.');
  });

  it('onDeployability: true while a runner can deploy it, false when none can (or it is already deployed)', async () => {
    const seen: boolean[] = [];
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    const { unmount } = render(<DeployPipelinePanel pipelineId="p1" onDeployability={(v) => seen.push(v)} />);
    await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' });
    expect(seen.at(-1)).toBe(true);
    unmount();
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'unhealthy' })]));
    render(<DeployPipelinePanel pipelineId="p1" onDeployability={(v) => seen.push(v)} />);
    await screen.findByTestId('deploy-no-runner-reasons');
    expect(seen.at(-1)).toBe(false);
  });
});

describe('autoStart (Create and deploy)', () => {
  it('opens the ONE step-up for the chosen runner and region as soon as the targets agree, then follows the deploy', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ regions: ['us-east-1', 'eu-west-1'] }), runner({ id: 'r2', label: 'dr' })]));
    render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'eu-west-1' }} />);
    const dialog = await screen.findByTestId('stepup-modal');
    expect(dialog).toHaveTextContent('Deploy to prod (eu-west-1)?');
    fireEvent.click(within(dialog).getByText('Confirm step-up'));
    await waitFor(() => expect(api.startPipelineDeploy).toHaveBeenCalledWith('p1', { runnerId: 'r1', region: 'eu-west-1' }, 'tok'));
    expect(await screen.findByTestId('deploy-progress')).toBeInTheDocument();
    expect(api.startPipelineDeploy).toHaveBeenCalledTimes(1);
  });

  it('cancelling that step-up leaves the normal choice (no second dialog)', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} />);
    fireEvent.click(within(await screen.findByTestId('stepup-modal')).getByText('Cancel step-up'));
    expect(await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' })).toBeInTheDocument();
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    expect(api.startPipelineDeploy).not.toHaveBeenCalled();
  });

  it('skips the deploy when the pipeline is already registered, or a deploy is already running (it is followed instead)', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' }, alreadyDeployed: true }));
    const { unmount } = render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} />);
    expect(await screen.findByText('This pipeline is already deployed.')).toBeInTheDocument();
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    unmount();
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' }, activeRequestId: 'd1' }));
    api.getPipelineDeploy.mockResolvedValue({ success: true, data: deploy({ status: 'deploying', stage: 'synthesizing' }) });
    render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} />);
    expect(await screen.findByTestId('deploy-progress')).toBeInTheDocument();
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    expect(api.startPipelineDeploy).not.toHaveBeenCalled();
  });

  it('a runner that can no longer deploy it falls back to the choice (no dialog)', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'unhealthy' }), runner({ id: 'r2', label: 'dr' })], { preferred: { runnerId: 'r2', region: null, via: 'only_usable' } }));
    render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} />);
    expect(await screen.findByRole('button', { name: 'Deploy to dr (us-east-1)' })).toBeInTheDocument();
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    // Not silently: the person chose prod, so the panel says why it asks again.
    expect(await screen.findByTestId('deploy-autostart-fallback')).toHaveTextContent('prod can no longer deploy it — choose another.');
  });

  it('a phase report follows the panel: confirming, then choosing once that step-up is cancelled', async () => {
    api.getDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    const phases: string[] = [];
    render(<DeployPipelinePanel pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} onPhase={(p) => phases.push(p)} />);
    fireEvent.click(within(await screen.findByTestId('stepup-modal')).getByText('Cancel step-up'));
    await screen.findByRole('button', { name: 'Deploy to prod (us-east-1)' });
    expect(phases).toContain('confirming');
    expect(phases.at(-1)).toBe('choosing');
  });
});
