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

const { buildStepEnv, buildStepCommands, explainStepEnv, stepOutputDirectory, STEP_BOOTSTRAP_CMD } = await import('../src/index.js');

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

  it('stepOutputDirectory turns a glob into the workspace', () => {
    expect(stepOutputDirectory('build/*')).toBe('.');
    expect(stepOutputDirectory('out')).toBe('out');
    expect(stepOutputDirectory(null)).toBeUndefined();
  });

  it('a plugin without commands still gets the bootstrap', () => {
    expect(buildStepCommands({})).toEqual({ installCommands: [STEP_BOOTSTRAP_CMD], commands: [STEP_BOOTSTRAP_CMD] });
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
