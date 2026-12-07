// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate → Create and deploy against the stubbed backend (the desktop flow
 * and its phone-width variant): an org with AI generation and a two-factor
 * session, a generation that yields a CodeConnections draft, one runner that
 * can deploy it, a Check that wants the source connection, the create, and the
 * created pipeline's deploy (started → deploying; the caller ends it).
 */

import type { Page } from '@playwright/test';
import { fakeJwt, OWNER, signedInPage } from '../backend';
import { PIPELINE_ID, RUNNER_PROD, TARGETS, deploy, stubDeployablePipeline } from './deploys';

const GENERATED = {
  project: 'web', organization: 'acme',
  synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
};
export const CONNECTION = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333';
const PROD = TARGETS.runners.find((r) => r.id === RUNNER_PROD)!;
const ok = (data: unknown) => ({ json: { success: true, data } });

/** Stub the whole flow; `srv` is the created pipeline's deploy state (set `srv.deploys` to move the deploy on). */
export async function stubGenerateCreateAndDeploy(page: Page) {
  // An org with AI generation (the Generate flow's entitlement).
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  // A two-factor session (`aal: 2`): deploying needs one, so "Deploy with" offers a runner only then.
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  // The generation stream (Server-Sent Events): the repo analysis, then the draft.
  await page.route('**/api/pipelines/generate/from-url/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: [
      { type: 'analyzing' },
      { type: 'analyzed', data: { repo: 'web', owner: 'acme', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: true, filesRead: ['package.json'], projectType: 'nodejs', packageManager: 'pnpm', languages: { TypeScript: 100 }, frameworks: [], hasDockerfile: false, hasCdkJson: false, description: '' } },
      { type: 'done', data: { props: GENERATED, description: 'Ships the web app', keywords: ['web'] } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  // "Deploy with" for the draft (not created yet): one runner can deploy it.
  api.on('GET /api/pipelines/deploy-targets', ok({ ...TARGETS, runners: [PROD], preferred: { runnerId: RUNNER_PROD, region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null, pipelineName: 'acme-web-pipeline' }));
  // The automatic Check: refused while the source has no connection, clean once it does.
  api.on('POST /api/pipelines/validate', (req) => {
    const connection = (req.json as { props?: { synth?: { source?: { options?: { connectionArn?: string } } } } }).props?.synth?.source?.options?.connectionArn;
    return ok(connection
      ? { valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } }
      : { valid: false, problems: [{ stage: 'source', message: 'Choose a source connection: a codestar source needs connectionArn.', details: { code: 'PIPELINE_SOURCE_INVALID', field: 'synth.source.options.connectionArn' } }], warnings: [], slot: { taken: false } });
  });
  api.on('POST /api/pipelines', { status: 201, json: { success: true, data: { inserted: true, pipeline: { id: PIPELINE_ID } } } });

  // The created pipeline's deploy: queued → deploying → deployed (registered by the deploy job).
  const srv = stubDeployablePipeline(api);
  api.on(`GET ${srv.path}/deploy-targets`, ok({ ...TARGETS, runners: [PROD], preferred: { runnerId: RUNNER_PROD, region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null }));
  srv.poll('rq-new');
  api.on(`POST ${srv.path}/deploys`, () => {
    srv.deploys.set('rq-new', deploy({ requestId: 'rq-new', status: 'deploying', stage: 'synthesizing', acceptedAt: '2026-11-27T10:00:05Z', deadlineAt: '2099-01-01T00:00:00Z' }));
    return { status: 202, json: { success: true, data: { requestId: 'rq-new', status: 'queued', runnerLabel: 'prod', region: 'us-east-1', reused: false } } };
  });

  return { api, srv };
}
