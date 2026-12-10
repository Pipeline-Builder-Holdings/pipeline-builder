// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The catalog and the sample templates declare only failure behaviors the
 * platform honors. A security plugin always fails the pipeline; the API refuses
 * `warn` / `ignore` on one (FAILURE_BEHAVIOR_NOT_ALLOWED), so a shipped spec or
 * template that set it would be refused by the release's own catalog load.
 *
 * Until 2026-12 the sample templates set `warn` on 15 scan steps and 27 security
 * specs defaulted to `warn`, while synth quietly ran them as `fail`: the
 * templates promised non-blocking scans the platform never delivered. This
 * reads the files the catalog loader publishes and applies the SAME rule
 * (api-core `failureBehaviorProblem`) the API applies.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from '@jest/globals';
import { checkPluginSpec, failureBehaviorProblem } from '@pipeline-builder/api-core';
import YAML from 'yaml';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PLUGINS = path.join(REPO, 'deploy/plugins');
const TEMPLATES = path.join(REPO, 'deploy/samples/templates');

/** Every catalog spec: name → { category, failureBehavior, file, raw }. */
function catalog(): Map<string, { category?: string; failureBehavior?: string; file: string; raw: unknown }> {
  const out = new Map<string, { category?: string; failureBehavior?: string; file: string; raw: unknown }>();
  for (const category of fs.readdirSync(PLUGINS, { withFileTypes: true })) {
    if (!category.isDirectory() || category.name.startsWith('_')) continue;
    for (const plugin of fs.readdirSync(path.join(PLUGINS, category.name), { withFileTypes: true })) {
      const file = path.join(PLUGINS, category.name, plugin.name, 'plugin-spec.yaml');
      if (!plugin.isDirectory() || !fs.existsSync(file)) continue;
      const raw = YAML.parse(fs.readFileSync(file, 'utf8')) as { name?: string; category?: string; failureBehavior?: string };
      if (raw?.name) out.set(raw.name, { category: raw.category, failureBehavior: raw.failureBehavior, file: path.relative(REPO, file), raw });
    }
  }
  return out;
}

const specs = catalog();
const templates = fs.readdirSync(TEMPLATES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

describe('failure behaviors the platform honors', () => {
  it('reads the catalog and the templates', () => {
    expect(specs.size).toBeGreaterThan(100);
    expect(templates.length).toBeGreaterThan(0);
    expect([...specs.values()].filter((s) => s.category === 'security').length).toBeGreaterThan(20);
  });

  it('no catalog spec declares warn / ignore on a security plugin (and each passes the upload schema)', () => {
    const bad = [...specs.values()]
      .filter((s) => failureBehaviorProblem(s.category, s.failureBehavior))
      .map((s) => `${s.file}: failureBehavior ${s.failureBehavior}`);
    expect(bad).toEqual([]);
    for (const s of specs.values()) {
      if (s.category !== 'security') continue;
      const checked = checkPluginSpec(s.raw);
      expect({ file: s.file, problem: checked.ok ? null : checked.message }).toEqual({ file: s.file, problem: null });
    }
  });

  it.each(templates)('%s sets no failure behavior the platform would refuse', (template) => {
    const parsed = JSON.parse(fs.readFileSync(path.join(TEMPLATES, template, 'template.json'), 'utf8')) as {
      props?: { stages?: Array<{ stageName?: string; steps?: Array<{ plugin?: { name?: string; filter?: { name?: string } }; failureBehavior?: string }> }> };
    };
    const bad: string[] = [];
    for (const stage of parsed.props?.stages ?? []) {
      for (const step of stage.steps ?? []) {
        const name = step.plugin?.filter?.name ?? step.plugin?.name;
        if (!name) continue;
        const problem = failureBehaviorProblem(specs.get(name)?.category, step.failureBehavior);
        if (problem) bad.push(`${stage.stageName}/${name}: ${problem}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
