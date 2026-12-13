// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * From prompt → review, through the REAL CreatePipelineModal (only `@/lib/api`
 * mocked): a codestar draft naming its repository chooses its Source
 * connection like the Git URL tab does — from the runner's listed connections,
 * the stored GitHub token, or a pasted ARN, whose account / region is checked
 * against the runner (blocking Create and deploy when it can't serve it). A
 * draft whose repository can't be read as one keeps the plain ARN field.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { clearQueryCache } from '@/lib/query-cache';
import { at } from './helpers/at';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));
jest.mock('@/hooks/useSessionAssurance', () => ({ __esModule: true, useSessionAssurance: () => 2 }));
jest.mock('@/components/pipeline/DeployPipelinePanel', () => ({ __esModule: true, DeployPipelinePanel: () => null }));

import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';

const ACCOUNT = '123456789012';
const ARN = `arn:aws:codeconnections:us-east-1:${ACCOUNT}:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333`;
const draft = (repo: string) => ({
  project: 'web', organization: 'acme',
  synth: { source: { type: 'codestar', options: { repo, branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
  stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'jest-runner' } }] }],
});
const VALID = { valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } };

function stream(events: Array<{ type: string; data?: unknown }>) {
  return (async function* run() { for (const e of events) yield e; })();
}

async function generateFromPrompt(repo: string) {
  apiFn('streamPipelineFromPrompt').mockImplementation(() => stream([{ type: 'done', data: { props: draft(repo), description: 'd', keywords: [] } }]));
  const onSubmit = jest.fn<AnyFn>().mockResolvedValue(true);
  render(<CreatePipelineModal isOpen onClose={jest.fn<AnyFn>()} onSubmit={onSubmit} createLoading={false} createError={null} createSuccess={null} canPublish initialTab="prompt" />);
  fireEvent.change(await screen.findByLabelText('Describe your pipeline'), { target: { value: 'Test and deploy a Node app' } });
  const button = screen.getByRole('button', { name: /Generate from prompt/ });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return { onSubmit };
}

beforeEach(() => {
  resetApiMock();
  clearQueryCache();
  mockAuthGuard({ can: () => true });
  apiFn('getAIProviders').mockResolvedValue({ success: true, data: { providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'm1', name: 'M1' }] }], default: { provider: 'anthropic', model: 'm1', available: true, configured: false } } });
  apiFn('getAskProviders').mockResolvedValue({ success: true, data: { providers: [] } });
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
  apiFn('getPipelineIdentity').mockResolvedValue({ success: true, data: { organization: 'acme' } });
  apiFn('validatePipeline').mockResolvedValue({ success: true, data: VALID });
  apiFn('getNewPipelineDeployTargets').mockResolvedValue({ success: true, data: {
    available: true, unavailableReason: null, preferred: { runnerId: 'r1', region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null, setupCommand: 'x', pipelineName: 'acme-web-pipeline',
    runners: [{ id: 'r1', label: 'prod', isOwn: true, ownerOrgName: null, regions: ['us-east-1'], deployable: true, reason: null, enableDeploy: null, isDefault: false }],
  } });
  apiFn('getSourceOptions').mockResolvedValue({ success: true, data: {
    available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: ACCOUNT, truncated: false, lastUsedConnectionArn: null,
    connections: [{ arn: ARN, name: 'acme-github', providerType: 'GitHub', status: 'AVAILABLE' }], githubToken: null, defaultSkipped: null,
  } });
});

describe('From prompt: the review\'s Source connection', () => {
  it('lists the runner\'s connections for the draft\'s repository, and creates with the one chosen', async () => {
    const { onSubmit } = await generateFromPrompt('acme/web');
    const select = await screen.findByRole('combobox', { name: /Source connection/ });
    await waitFor(() => expect(apiFn('getSourceOptions')).toHaveBeenCalledWith(expect.objectContaining({ gitUrl: 'https://github.com/acme/web', runnerId: 'r1', region: 'us-east-1' }), expect.anything()));
    fireEvent.change(select, { target: { value: ARN } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ synth: { source: { type: 'codestar', options: { repo: 'acme/web', connectionArn: ARN } } } });
  });

  it('a pasted ARN in another region blocks Create and deploy, saying why', async () => {
    await generateFromPrompt('acme/web');
    fireEvent.change(await screen.findByRole('combobox', { name: /Source connection/ }), { target: { value: '__paste__' } });
    fireEvent.change(screen.getByLabelText(/Connection ARN/), { target: { value: ARN.replace('us-east-1', 'eu-west-1') } });
    fireEvent.click(screen.getByRole('button', { name: 'More create options' }));
    const item = screen.getByRole('menuitem', { name: 'Create and deploy' });
    await waitFor(() => expect(item).toHaveAccessibleDescription(/This connection is in eu-west-1, but the pipeline deploys to us-east-1/));
    expect(item).toHaveAttribute('aria-disabled', 'true');
  });

  it('a repository that can\'t be read as one (templated) keeps the plain ARN field', async () => {
    await generateFromPrompt('{{ vars.repo }}');
    expect(await screen.findByLabelText(/Source connection/)).toHaveAttribute('type', 'text');
    expect(apiFn('getSourceOptions')).not.toHaveBeenCalled();
  });
});
