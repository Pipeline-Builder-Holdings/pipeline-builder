// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * load-plugins.sh's build verdict, run for real against fixture API bodies.
 *
 * A fresh install's plugin service creates its own remediation-canary-* plugins
 * in the system org, and their build failures land in the same queue triage the
 * loader reads. The loader used to add the queue's TOTAL failure count to its
 * own, so an install whose every uploaded plugin built cleanly was declared
 * failed (and init stopped at the toolchain). Only failures of what THIS run
 * uploaded may count.
 */

import { spawnSync } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import { REPO_ROOT } from '../src/index.js';

const SCRIPT = join(REPO_ROOT, 'deploy/bin/plugin-build-verdict.py');

function run(
  mode: 'counts' | 'groups', uploaded: string[][], plugins: unknown[], groups: unknown[], since?: string,
  failed?: unknown,
) {
  const dir = mkdtempSync(join(tmpdir(), 'verdict-'));
  writeFileSync(join(dir, 'uploaded'), uploaded.map((r) => r.join('\t')).join('\n') + '\n');
  writeFileSync(join(dir, 'list.json'), JSON.stringify({ data: { plugins } }));
  writeFileSync(join(dir, 'triage.json'), JSON.stringify({ data: { totalFailed: 99, groups } }));
  const args = ['-I', SCRIPT, mode, join(dir, 'uploaded'), join(dir, 'list.json'), join(dir, 'triage.json')];
  if (since !== undefined) args.push(since);
  if (failed !== undefined) {
    writeFileSync(join(dir, 'failed.json'), typeof failed === 'string' ? failed : JSON.stringify(failed));
    args.push(join(dir, 'failed.json'));
  }
  const r = spawnSync('python3', args, { encoding: 'utf8' });
  expect(r.status).toBe(0);
  return r.stdout;
}

const canaryGroup = {
  category: 'validation',
  count: 11,
  pluginNames: Array.from({ length: 11 }, (_, i) => `remediation-canary-${i}`),
  samples: [],
};

describe('plugin-build-verdict.py', () => {
  it('ignores failures of plugins this run did not upload (the canaries)', () => {
    const out = run('counts', [['lint', '1.0.0']], [{ name: 'lint', version: '1.0.0', imageDigest: 'sha256:a' }], [canaryGroup]);
    expect(out.trim()).toBe('1 0 11');
  });

  it('counts an uploaded plugin whose build failed and has not built', () => {
    const out = run('counts', [['lint', '1.0.0'], ['veracode', '2.0.0']],
      [{ name: 'lint', version: '1.0.0', imageDigest: 'sha256:a' }, { name: 'veracode', version: '2.0.0' }],
      [{ category: 'PLUGIN_VULN_GATE', count: 1, pluginNames: ['veracode'], samples: [{ pluginName: 'veracode', version: '2.0.0' }] }, canaryGroup]);
    expect(out.trim()).toBe('1 1 11');
  });

  it('does not count a failure that has since built (a retried build)', () => {
    const out = run('counts', [['lint', '1.0.0']], [{ name: 'lint', version: '1.0.0', imageDigest: 'sha256:a' }],
      [{ category: 'timeout', count: 1, pluginNames: ['lint'], samples: [{ pluginName: 'lint', version: '1.0.0' }] }]);
    expect(out.trim()).toBe('1 0 0');
  });

  it('does not blame a new upload for an OLDER version\'s failed job of the same name', () => {
    const out = run('counts', [['lint', '2.0.0']], [{ name: 'lint', version: '2.0.0' }],
      [{ category: 'timeout', count: 1, pluginNames: ['lint'], samples: [{ pluginName: 'lint', version: '1.0.0' }] }]);
    expect(out.trim()).toBe('0 0 1');
  });

  it('counts a metadata_only plugin as built without an image digest', () => {
    const out = run('counts', [['approve', '1.0.0']], [{ name: 'approve', version: '1.0.0', buildType: 'metadata_only' }], []);
    expect(out.trim()).toBe('1 0 0');
  });

  it('lists only this run\'s failures in the per-category breakdown', () => {
    const out = run('groups', [['veracode', '2.0.0']], [{ name: 'veracode', version: '2.0.0' }],
      [{ category: 'PLUGIN_VULN_GATE', count: 1, pluginNames: ['veracode'], samples: [{ pluginName: 'veracode', version: '2.0.0' }] }, canaryGroup]);
    expect(out).toContain('1x PLUGIN_VULN_GATE - veracode');
    expect(out).not.toContain('remediation-canary');
  });

  describe('with the run start time (SINCE)', () => {
    const SINCE = '2026-11-22T04:29:00Z';
    const pending = [{ name: 'jacoco', version: '1.2.0' }];
    const group = (failedAt: string | null, pluginNames = ['jacoco']) => ({
      category: 'auth-secrets',
      count: 1,
      pluginNames,
      samples: [{ pluginName: 'jacoco', version: '1.2.0', failedAt }],
    });

    it('does not count an earlier run\'s failed job of the SAME version against a re-upload still building', () => {
      expect(run('counts', [['jacoco', '1.2.0']], pending, [group('2026-11-22T03:20:00.000Z')], SINCE).trim()).toBe('0 0 1');
    });

    it('still counts a failure that finished after the run started', () => {
      expect(run('counts', [['jacoco', '1.2.0']], pending, [group('2026-11-22T04:40:00.000Z')], SINCE).trim()).toBe('0 1 0');
    });

    it('still counts a name another group lists without a sample (it may hold a recent failure)', () => {
      const unsampled = { category: 'timeout', count: 1, pluginNames: ['jacoco'], samples: [] };
      expect(run('counts', [['jacoco', '1.2.0']], pending, [group('2026-11-22T03:20:00.000Z'), unsampled], SINCE).trim()).toBe('0 1 0');
    });

    it('treats a sample with no failedAt as recent', () => {
      expect(run('counts', [['jacoco', '1.2.0']], pending, [group(null)], SINCE).trim()).toBe('0 1 0');
    });

    it('without SINCE, counts the old failed job as before', () => {
      expect(run('counts', [['jacoco', '1.2.0']], pending, [group('2026-11-22T03:20:00.000Z')]).trim()).toBe('0 1 0');
    });
  });

  describe('with the failed jobs themselves (FAILED_JSON, /queue/failed)', () => {
    const SINCE = '2026-12-25T16:14:00Z';
    const uploaded = [['pipeline-bootstrap', '1.1.95'], ['cdk-synth', '1.1.95']];
    const building = [{ name: 'pipeline-bootstrap', version: '1.1.94', imageDigest: 'sha256:a' }, { name: 'cdk-synth', version: '1.1.94', imageDigest: 'sha256:b' }];
    // The live triage on 2026-12-25: the toolchain NAMES sit in a 102-plugin
    // category whose 20 samples are all other plugins.
    const crowded = {
      category: 'other',
      count: 102,
      pluginNames: ['cdk-synth', 'pipeline-bootstrap', 'veracode'],
      samples: [{ pluginName: 'veracode', version: '1.0.4', failedAt: '2026-12-24T22:05:11.119Z' }],
    };
    const job = (pluginName: string, version: string | null, failedAt: string | null) => ({ pluginName, version, failedAt, error: 'x' });
    const page = (jobs: unknown[], hasMore = false) => ({ data: { jobs, pagination: { limit: 200, offset: 0, hasMore } } });
    const old = [job('veracode', '1.0.4', '2026-12-24T22:05:11.119Z'), job('cdk-synth', '1.1.93', '2026-12-24T06:36:21.252Z'), job('pipeline-bootstrap', '1.1.93', '2026-12-24T06:36:21.159Z')];

    it('does not blame a build still running for an OLDER version\'s failed job (the 2026-12-25 false failure)', () => {
      // Triage alone: both names are unsampled, so both count as failed.
      expect(run('counts', uploaded, building, [crowded], SINCE).trim()).toBe('0 2 1');
      // With the failed jobs: nothing of this run failed.
      expect(run('counts', uploaded, building, [crowded], SINCE, page(old)).trim()).toBe('0 0 0');
    });

    it('counts an upload whose exact name+version failed during the run', () => {
      const jobs = [job('cdk-synth', '1.1.95', '2026-12-25T16:30:00Z'), ...old];
      expect(run('counts', uploaded, building, [crowded], SINCE, page(jobs)).trim()).toBe('0 1 0');
    });

    it('counts a recent failure of a different version as someone else\'s', () => {
      const jobs = [job('cdk-synth', '1.1.94', '2026-12-25T16:30:00Z'), ...old];
      expect(run('counts', uploaded, building, [crowded], SINCE, page(jobs)).trim()).toBe('0 0 1');
    });

    it('treats a failed job with no failedAt as recent', () => {
      expect(run('counts', uploaded, building, [crowded], SINCE, page([job('cdk-synth', '1.1.95', null)])).trim()).toBe('0 1 0');
    });

    it('does not count a failure that has since built', () => {
      const built = [{ name: 'cdk-synth', version: '1.1.95', imageDigest: 'sha256:c' }];
      expect(run('counts', [['cdk-synth', '1.1.95']], built, [], SINCE, page([job('cdk-synth', '1.1.95', '2026-12-25T16:30:00Z')])).trim()).toBe('1 0 0');
    });

    it('falls back to triage when a full page may hide this run\'s failures', () => {
      // hasMore and every job on the page is inside the run: the page is not the whole run.
      const recent = [job('veracode', '1.0.5', '2026-12-25T16:20:00Z')];
      expect(run('counts', uploaded, building, [crowded], SINCE, page(recent, true)).trim()).toBe('0 2 1');
    });

    it('trusts a full page once its oldest job predates the run', () => {
      expect(run('counts', uploaded, building, [crowded], SINCE, page(old, true)).trim()).toBe('0 0 0');
    });

    it('falls back to triage when the failed-jobs body is unreadable', () => {
      expect(run('counts', uploaded, building, [crowded], SINCE, '<html>502</html>').trim()).toBe('0 2 1');
    });

    it('names the category from triage, and lists a failure no category names', () => {
      const jobs = [job('cdk-synth', '1.1.95', '2026-12-25T16:30:00Z'), job('pipeline-bootstrap', '1.1.95', '2026-12-25T16:31:00Z')];
      const triage = [{ category: 'timeout', count: 1, pluginNames: ['cdk-synth'], samples: [] }];
      const out = run('groups', uploaded, building, triage, SINCE, page(jobs));
      expect(out).toContain('1x timeout - cdk-synth');
      expect(out).toContain('1x uncategorised - pipeline-bootstrap');
    });
  });

  it('reads an unreadable API body as nothing built and nothing failed, never a crash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verdict-'));
    writeFileSync(join(dir, 'uploaded'), 'lint\t1.0.0\n');
    writeFileSync(join(dir, 'list.json'), '<html>502</html>');
    writeFileSync(join(dir, 'triage.json'), '');
    const r = spawnSync('python3', ['-I', SCRIPT, 'counts', join(dir, 'uploaded'), join(dir, 'list.json'), join(dir, 'triage.json')], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('0 0 0');
  });
});
