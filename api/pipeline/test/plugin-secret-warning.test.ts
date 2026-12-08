// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create Check warns when a step's plugin needs a secret in the account the
 * pipeline deploys to (QA 2026-12-07: a generated draft with snyk-python passed
 * the Check, then the deploy stopped at synth with ACCOUNT_SECRETS_MISSING:
 * SNYK_TOKEN). A warning, never a refusal: the platform can't see the account.
 */

import { describe, it, expect, jest } from '@jest/globals';

const mockContracts = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  checkPluginContracts: (...a: unknown[]) => mockContracts(...a),
}));

const { checkPipelinePlugins } = await import('../src/helpers/plugin-save-check.js');

describe('checkPipelinePlugins: plugins that need secrets', () => {
  it('warns per step with the exact Secrets Manager path synth reads, and never refuses', async () => {
    mockContracts.mockResolvedValue({
      violations: [],
      vulnerabilities: [],
      unresolved: [],
      secretNeeds: [{ step: 'Security/snyk-python', plugin: 'snyk-python', secrets: ['SNYK_TOKEN'] }],
    });
    const check = await checkPipelinePlugins({}, '000000000000000000000001');
    expect(check.refusals).toEqual([]);
    expect(check.warnings).toEqual([{
      stepKey: 'Security/snyk-python',
      plugin: 'snyk-python',
      code: 'PLUGIN_SECRET_REQUIRED',
      severity: 'warning',
      message: 'snyk-python needs the secret SNYK_TOKEN: store it in the AWS account you deploy to as '
        + 'pipeline-builder/000000000000000000000001/SNYK_TOKEN before deploying, or remove the step — '
        + 'otherwise the deploy stops with "Secrets this pipeline needs are not in the runner\'s AWS account".',
    }]);
  });

  it('names every secret a plugin needs', async () => {
    mockContracts.mockResolvedValue({
      violations: [],
      vulnerabilities: [],
      unresolved: [],
      secretNeeds: [{ step: 'Deploy/x', plugin: 'acme/x', secrets: ['A_TOKEN', 'B_KEY'] }],
    });
    const [w] = (await checkPipelinePlugins({}, 'org-1')).warnings;
    expect(w!.message).toContain('needs the secrets A_TOKEN, B_KEY: store them');
    expect(w!.message).toContain('pipeline-builder/org-1/A_TOKEN, pipeline-builder/org-1/B_KEY');
  });

  it('adds nothing when no step needs a secret', async () => {
    mockContracts.mockResolvedValue({ violations: [], vulnerabilities: [], unresolved: [], secretNeeds: [] });
    expect((await checkPipelinePlugins({}, 'org-1')).warnings).toEqual([]);
  });
});
