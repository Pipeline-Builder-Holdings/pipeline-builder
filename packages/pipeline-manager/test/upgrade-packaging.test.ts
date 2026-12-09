// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What a release must ship for connectors to self-upgrade to it (all generated
 * by projen from .projenrc.ts): the package.json protocol marker the upgrade
 * job checks, the job and renderer bundles, and the compiled version in every
 * handler bundle (without it a deployed runner reports 0.0.0 and every
 * upgrade ends UPGRADE_VERSION_NOT_REPORTED).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { SELF_UPGRADE_PROTOCOL } from '@pipeline-builder/api-core/pipeline-runners';

const root = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, any>;
const tasks = JSON.parse(readFileSync(join(root, '.projen/tasks.json'), 'utf8')) as { tasks: Record<string, { steps?: Array<{ exec?: string; spawn?: string }> }> };
const bundleSteps = (tasks.tasks.bundle?.steps ?? []).map((s) => s.exec ?? '');
const bundleOf = (outfile: string) => bundleSteps.find((s) => s.includes(`--outfile=${outfile}`));

describe('the published package', () => {
  it('declares the self-upgrade protocol it speaks', () => {
    expect(pkg.pipelineBuilder).toEqual({ selfUpgradeProtocol: SELF_UPGRADE_PROTOCOL });
  });

  it('publishes with npm provenance', () => {
    expect(pkg.publishConfig.provenance).toBe(true);
  });
});

describe('the Lambda / job bundles (the `bundle` task, run by post-compile)', () => {
  it('post-compile runs the bundle task', () => {
    expect(tasks.tasks['post-compile']!.steps).toContainEqual({ spawn: 'bundle' });
  });

  it.each(['runner-handler', 'token-renew-handler', 'events-handler', 'runner-upgrade-job', 'account-template-render'])(
    'dist/lambda/%s.js inlines the package version read at bundle time',
    (name) => {
      const step = bundleOf(`dist/lambda/${name}.js`);
      expect(step).toBeDefined();
      expect(step).toContain('--define:PB_COMPILED_VERSION=$(node -p "JSON.stringify(require(\'./package.json\').version)")');
    },
  );

  it('bundles the upgrade job minified for the build image\'s Node 20, and the renderer for Node 20', () => {
    const job = bundleOf('dist/lambda/runner-upgrade-job.js')!;
    expect(job).toMatch(/^esbuild src\/upgrade\/job\.ts /);
    expect(job).toContain(' --minify');
    expect(job).toContain(' --target=node20 ');
    const render = bundleOf('dist/lambda/account-template-render.js')!;
    expect(render).toMatch(/^esbuild src\/upgrade\/render-entry\.ts /);
    expect(render).toContain(' --target=node20 ');
  });
});
