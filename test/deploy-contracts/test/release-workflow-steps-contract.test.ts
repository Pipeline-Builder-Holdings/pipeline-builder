// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The release workflow carries no step that does nothing: a git identity
 * only in the jobs that commit, no echo-only "details" steps (the step that
 * computes a value prints it), and the frontend artifact downloaded straight
 * into the workspace rather than into a directory that is then copied over.
 */

import { describe, it, expect } from '@jest/globals';
import { parse } from 'yaml';
import { read } from '../src/index.js';

type Step = { name?: string; run?: string; uses?: string; with?: Record<string, string> };
type Job = { steps: Step[] };

const jobs = (parse(read('.github/workflows/release.yml')) as { jobs: Record<string, Job> }).jobs;

describe('release workflow steps', () => {
  it('sets a git identity only in the jobs that commit or tag', () => {
    const withIdentity = Object.entries(jobs)
      .filter(([, j]) => j.steps.some((s) => (s.run ?? '').includes('git config user.email')))
      .map(([k]) => k)
      .sort();
    expect(withIdentity).toEqual(['build', 'record_build', 'verify_release']);
    for (const k of withIdentity) {
      const runs = jobs[k].steps.map((s) => s.run ?? '').join('\n');
      expect(runs).toMatch(/git (commit|push|tag)|nx release|--follow-tags/);
    }
  });

  it('has no echo-only steps', () => {
    const echoOnly = Object.entries(jobs).flatMap(([k, j]) => j.steps
      .filter((s) => s.run && s.run.split('&&').every((c) => /^\s*echo\s/.test(c) && !c.includes('>>')))
      .map((s) => `${k}: ${s.name}`));
    expect(echoOnly).toEqual([]);
  });

  it('downloads the frontend artifact straight into the workspace', () => {
    const dl = jobs.publish.steps.find((s) => (s.uses ?? '').startsWith('actions/download-artifact'));
    expect(dl?.with?.path).toBe('.');
    expect(jobs.publish.steps.map((s) => s.run ?? '').join('\n')).not.toMatch(/\bcp -r/);
  });
});
