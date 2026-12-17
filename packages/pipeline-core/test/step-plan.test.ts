// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CDK-free step plan: the env and commands a plugin step runs with, shared
 * by the CodeBuild step builder and by anything that explains a step (Ask).
 * Imported from the package ROOT so the test also pins that the root exports it.
 */

import { describe, expect, it, jest } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const {
  buildStepEnv, buildStepCommands, explainBuiltStepEnv, explainStepEnv, requiredStepSecrets, stepOutputDirectory, stepUploadsReports,
  SECURITY_REPORT_KEY_ENV, SECURITY_REPORT_UPLOAD_ENV, STEP_ACTION_ENV, STEP_BOOTSTRAP_CMD,
} = await import('../src/index.js');

describe('buildStepEnv', () => {
  it('merges plugin env, then non-CDK metadata, then the step env (last wins)', () => {
    const env = buildStepEnv(
      { env: { A: 'plugin', B: 'plugin', C: 'plugin' } },
      { 'B': 'meta', 'aws:cdk:codebuild:timeout': 30, 'N': 3 },
      { C: 'step', D: 'step' },
    );
    expect(env).toEqual({ A: 'plugin', B: 'meta', C: 'step', N: '3', D: 'step' });
  });

  it('handles no plugin env and no step env', () => {
    expect(buildStepEnv({}, {})).toEqual({});
  });
});

describe('buildStepCommands', () => {
  it('orders install and build commands around the plugin commands, each after the bootstrap', () => {
    const plan = buildStepCommands(
      { installCommands: ['plugin-install'], commands: ['plugin-build'] },
      { preInstallCommands: ['pre-install'], postInstallCommands: ['post-install'], preCommands: ['pre'], postCommands: ['post'] },
    );
    expect(plan.installCommands).toEqual([STEP_BOOTSTRAP_CMD, 'pre-install', 'plugin-install', 'post-install']);
    expect(plan.commands).toEqual([STEP_BOOTSTRAP_CMD, 'pre', 'plugin-build', 'post']);
  });

  it('wraps only the build commands for failureBehavior', () => {
    const plan = buildStepCommands({ installCommands: ['i'], commands: ['b'] }, undefined, 'ignore');
    expect(plan.installCommands).toEqual([STEP_BOOTSTRAP_CMD, 'i']);
    expect(plan.commands[0]).toBe(STEP_BOOTSTRAP_CMD);
    expect(plan.commands.slice(1)).not.toEqual(['b']);
    expect(plan.commands.slice(1).join('\n')).toContain('b');
  });

  it('an exemption gate wraps the build commands instead of failureBehavior', () => {
    const plan = buildStepCommands({ commands: ['scan'] }, undefined, 'fail', { id: 'ex-1', expiresAt: '2030-01-01T00:00:00Z' });
    expect(plan.commands.slice(1).join('\n')).toContain('ex-1');
  });

  it('a plugin with an output directory creates it first in install, before the pipeline\'s pre-install commands', () => {
    const plan = buildStepCommands({ primaryOutputDirectory: 'trivy-reports', installCommands: ['i'] }, { preInstallCommands: ['pre-install'] });
    expect(plan.installCommands).toEqual([STEP_BOOTSTRAP_CMD, 'mkdir -p "trivy-reports" && touch "trivy-reports/.gitkeep"', 'pre-install', 'i']);
    expect(plan.commands).toEqual([STEP_BOOTSTRAP_CMD]);
  });

  it.each([['a glob (the whole workspace)', '**/*'], ['the workspace itself', '.'], ['none', null], ['empty', '']])(
    'creates no output directory for %s', (_label, dir) => {
      expect(buildStepCommands({ primaryOutputDirectory: dir }).installCommands).toEqual([STEP_BOOTSTRAP_CMD]);
    });

  it('a plugin without commands still gets the bootstrap', () => {
    expect(buildStepCommands({})).toEqual({ installCommands: [STEP_BOOTSTRAP_CMD], commands: [STEP_BOOTSTRAP_CMD] });
  });
});

describe('stepOutputDirectory — the CodeBuild artifact base-directory', () => {
  it('turns a glob into the workspace root', () => {
    expect(stepOutputDirectory('**/*')).toBe('.');
    expect(stepOutputDirectory('build/*')).toBe('.');
    expect(stepOutputDirectory('out?')).toBe('.');
  });

  it('keeps a plain directory and passes "no directory" through', () => {
    expect(stepOutputDirectory('trivy-reports')).toBe('trivy-reports');
    expect(stepOutputDirectory('.')).toBe('.');
    expect(stepOutputDirectory(null)).toBeUndefined();
    expect(stepOutputDirectory(undefined)).toBeUndefined();
    expect(stepOutputDirectory('')).toBeUndefined();
  });
});

describe('explainStepEnv', () => {
  it('lists every source that set a name, in merge order, with the winning value', () => {
    const rows = explainStepEnv(
      { env: { A: 'plugin', B: 'plugin', C: 'plugin' } },
      { 'B': 'meta', 'C': 'meta', 'aws:cdk:codebuild:timeout': 30 },
      { C: 'step', D: 'step' },
    );
    expect(rows).toEqual([
      { name: 'A', value: 'plugin', setBy: ['plugin'] },
      { name: 'B', value: 'meta', setBy: ['plugin', 'metadata'] },
      { name: 'C', value: 'step', setBy: ['plugin', 'metadata', 'step'] },
      { name: 'D', value: 'step', setBy: ['step'] },
    ]);
  });

  it('agrees with buildStepEnv on every value', () => {
    const plugin = { env: { X: '1', Y: '2' } };
    const metadata = { Y: 'm', Z: true };
    const custom = { X: 's' };
    const env = buildStepEnv(plugin, metadata, custom);
    const explained = explainStepEnv(plugin, metadata, custom);
    expect(Object.fromEntries(explained.map((r) => [r.name, r.value]))).toEqual(env);
  });
});

// What the step builder (createCodeBuildStep) adds on top of the plan's env:
// the required Secrets Manager secrets, the report-upload key when the step opts
// in, and the action env. pipeline-helpers builds from these same exports.
describe('the env the step builder adds', () => {
  it('names the action env every step gets', () => {
    expect(STEP_ACTION_ENV).toEqual({ PIPELINE_EXECUTION_ID: '#{codepipeline.PipelineExecutionId}' });
  });

  it('injects only REQUIRED secrets, and the report key only when the step opts in', () => {
    expect(requiredStepSecrets({ secrets: [{ name: 'A', required: true }, { name: 'B', required: false }] })).toEqual([{ name: 'A', required: true }]);
    expect(requiredStepSecrets({})).toEqual([]);
    expect(stepUploadsReports({ [SECURITY_REPORT_UPLOAD_ENV]: 'true' })).toBe(true);
    expect(stepUploadsReports({ [SECURITY_REPORT_UPLOAD_ENV]: 'yes' })).toBe(false);
    expect(SECURITY_REPORT_KEY_ENV).toBe('PB_SECURITY_REPORT_KEY');
  });

  it('explains the built env: plan layers, then secrets (never a value), then the action env', () => {
    const rows = explainBuiltStepEnv(
      { env: { TOKEN: 'plugin-default', PIPELINE_EXECUTION_ID: 'x' }, secrets: [{ name: 'TOKEN', required: true }, { name: 'OPT', required: false }] },
      {},
      { [SECURITY_REPORT_UPLOAD_ENV]: 'true' },
    );
    expect(rows).toEqual([
      { name: 'TOKEN', value: '', setBy: ['plugin', 'secret'] },
      { name: 'PIPELINE_EXECUTION_ID', value: '#{codepipeline.PipelineExecutionId}', setBy: ['plugin', 'build'] },
      { name: SECURITY_REPORT_UPLOAD_ENV, value: 'true', setBy: ['step'] },
      { name: SECURITY_REPORT_KEY_ENV, value: '', setBy: ['secret'] },
    ]);
  });

  it('adds no report key without the opt-in', () => {
    expect(explainBuiltStepEnv({}, {}, {}).map((r) => r.name)).toEqual(['PIPELINE_EXECUTION_ID']);
  });
});
