// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A sample template asks the person instantiating it only for what the platform
 * cannot know.
 *
 * Every sample used to declare a required `orgId` input ("your organization's
 * ID, the UUID") only to build `secretsmanager:pipeline-builder/{{
 * pipeline.vars.orgId }}/github-token` — which is exactly what a GitHub source
 * with NO `token` already reads (pipeline-core source-builder: the org's
 * `pipeline-builder/<orgId>/github-token`, or the repository owner's
 * `…/github-token/<owner>`), and the org id is already in the synth scope as
 * `{{ pipeline.orgId }}`. The create form then made everyone paste a UUID, and
 * a typo silently pointed the pipeline at another path.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from '@jest/globals';
import { REPO_ROOT, read } from '../src/index.js';

const TEMPLATES_DIR = 'deploy/samples/templates';

/** Values the synth scope already provides (`{{ pipeline.* }}`): never an input. */
const PLATFORM_PROVIDED = /^(org(anization)?(_?id)?|project(_?name)?|pipeline_?name)$/i;

const templates = readdirSync(join(REPO_ROOT, TEMPLATES_DIR), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => ({ name: d.name, json: JSON.parse(read(`${TEMPLATES_DIR}/${d.name}/template.json`)) as Record<string, unknown> }));

describe('sample templates ask only for what the platform cannot know', () => {
  it('finds the samples', () => {
    expect(templates.length).toBeGreaterThan(0);
  });

  it.each(templates.map((t) => [t.name, t.json] as const))('%s declares no platform-provided input', (_name, json) => {
    const names = ((json.inputs ?? []) as Array<{ name: string }>).map((i) => i.name);
    expect(names.filter((n) => PLATFORM_PROVIDED.test(n))).toEqual([]);
  });

  it.each(templates.map((t) => [t.name, t.json] as const))('%s leaves the GitHub token to the org default', (_name, json) => {
    // The source's own default is the org's (or repository owner's) token secret;
    // spelling it out only adds a variable that can be wrong.
    expect(JSON.stringify(json)).not.toMatch(/github-token/);
  });
});

/** Every long flag a source file declares with `.option(` / `.requiredOption(`. */
const declaredFlags = (rel: string): string[] =>
  [...read(rel).matchAll(/\.(?:required)?[oO]ption\(\s*'(?:-\w, )?(--[a-z][a-z-]*)/g)].map((m) => m[1]!);

describe('every `template instantiate` the samples and docs show is one the CLI accepts', () => {
  const allowed = new Set([
    '--help', // commander's own
    ...declaredFlags('packages/pipeline-manager/src/commands/instantiate-template.ts'),
    ...declaredFlags('packages/pipeline-manager/src/utils/command-utils.ts'),
    ...declaredFlags('packages/pipeline-manager/src/cli.ts'),
  ]);
  const files = ['deploy/samples/ci', 'deploy/samples/templates', 'docs'].flatMap((dir) => (readdirSync(join(REPO_ROOT, dir), { recursive: true }) as string[])
    .filter((f) => /\.(md|ya?ml)$/.test(f)).map((f) => `${dir}/${f}`));

  it('knows the command\'s flags', () => {
    expect(allowed).toContain('--project');
    expect(allowed).not.toContain('--organization');
  });

  it.each(files)('%s', (rel) => {
    const lines = read(rel).split('\n');
    const used: string[] = [];
    lines.forEach((line, i) => {
      if (!line.includes('pipeline-manager template instantiate')) return;
      // The invocation: its line, continued (`\`) or folded (YAML `>`, next line a flag).
      let command = line.slice(line.indexOf('pipeline-manager template instantiate'));
      for (let j = i; lines[j]!.trimEnd().endsWith('\\') || /^\s*--/.test(lines[j + 1] ?? ''); j++) command += ` ${lines[j + 1]}`;
      const own = command.split(/\||`/)[0]!;
      used.push(...[...own.matchAll(/(?<![\w-])(--[a-z][a-z-]*|-o)(?=[\s=]|$)/g)].map((f) => f[1]!));
    });
    expect(used.filter((f) => !allowed.has(f))).toEqual([]);
  });
});
