// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The diagnosis tools' shaping, driven through `diagnoseTools` directly:
 * the failure reason of a run, the DORA drivers that say what flakes and which
 * errors recur, and the install audit's upgrade / warning / block shapes. Every
 * piece of someone else's text is masked and capped by `asUntrusted` (rule R6);
 * secrets are built in code.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { diagnoseTools } = await import('../src/services/tools/diagnose.js');

/** A secret-shaped value, built in code (never a literal key-shaped string). */
const SECRET = 'x'.repeat(24);

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let reporting: Client;
let plugin: Client;
let pipeline: Client;

beforeEach(() => {
  reporting = client();
  plugin = client();
  pipeline = client();
});

type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
function run(name: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const deps = {
    orgId: 'org-own',
    reporting,
    plugin,
    pipeline,
    opsCenter: client(),
    quota: client(),
    compliance: client(),
    emailStatus: async () => 'unknown',
    holdsPermission: () => true,
    profile: { emailEnabled: null },
  } as never;
  const tools = diagnoseTools(deps) as unknown as Record<string, { execute: Exec }>;
  return tools[name]!.execute(input);
}

/** Route the reporting client's GETs by path prefix; an unrouted path answers empty. */
function routeReports(table: Record<string, unknown>) {
  reporting.get.mockImplementation(async (path: unknown) => {
    const p = String(path);
    const key = Object.keys(table).sort((a, b) => b.length - a.length).find((k) => p.startsWith(k));
    return key === undefined ? { data: {} } : table[key];
  });
}

const CUT = /\[CUT: \d+ more characters\]$/;

describe('inspect_pipeline_run — the failure reason', () => {
  it('keeps each run\'s failure code + masked, capped message and whether it was retried; names the most common code', async () => {
    routeReports({
      '/reports/execution/list': {
        data: {
          executions: [
            { execution_id: 'e1', status: 'failed', failing_stage: 'Build', failing_action: 'unit', retried: true, failure: { code: 'BUILD_FAILED', message: `npm ERR! token=${SECRET} ` + 'y'.repeat(3000), stack: 'dropped' } },
            { execution_id: 'e2', status: 'failed', failing_stage: 'Build', failure: { code: 'BUILD_FAILED', message: 'tests failed' } },
            { execution_id: 'e3', status: 'failed', failure: { code: 'SYNTH_REFUSED', message: 'refused' } },
            { execution_id: 'e4', status: 'succeeded', retried: false, failure: null },
          ],
        },
      },
    });
    const out = await run('inspect_pipeline_run', { pipelineId: 'p1' });
    const [first, , , last] = out.executions as Array<Record<string, unknown>>;
    const failure = first!.failure as Record<string, unknown>;
    expect(Object.keys(failure).sort()).toEqual(['code', 'message']);
    expect(failure.code).toBe('BUILD_FAILED');
    expect(failure.message).toContain('[REDACTED');
    expect(String(failure.message)).toMatch(CUT);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(first!.retried).toBe(true);
    expect(last!.failure).toBeNull();
    expect(last!.retried).toBe(false);
    expect((out.summary as Record<string, unknown>).mostCommonFailureCode).toBe('BUILD_FAILED');
  });
});

describe('inspect_dora_drivers — what flakes and which errors recur', () => {
  it('reads the flaky-stage and error-pattern reports over the same window, shaped and capped', async () => {
    routeReports({
      '/reports/execution/flaky-stages': {
        data: { stages: [{ pipeline_id: 'p1', pipeline_name: 'api', stage_name: 'Test', flaky_runs: 3, runs: 10, flake_pct: 30, flaky_actions: ['unit'], last_flaked: 'T', internal: 'dropped' }] },
      },
      '/reports/execution/error-patterns': {
        data: {
          categories: [{
            category: 'test-failure',
            occurrences: 7,
            affected_pipelines: 2,
            last_seen: 'T',
            extra: 'dropped',
            patterns: [{ error_pattern: `assert failed password=${SECRET} ` + 'z'.repeat(2000), occurrences: 5 }],
          }],
        },
      },
    });
    const out = await run('inspect_dora_drivers', { from: '2026-09-01T00:00:00Z', to: '2026-09-23T00:00:00Z' });
    const window = 'from=2026-09-01T00%3A00%3A00Z&to=2026-09-23T00%3A00%3A00Z';
    expect(reporting.get).toHaveBeenCalledWith(`/reports/execution/flaky-stages?${window}&limit=20`);
    expect(reporting.get).toHaveBeenCalledWith(`/reports/execution/error-patterns?${window}&limit=20`);
    const drivers = out.drivers as Record<string, unknown>;
    expect(drivers.flakyStages).toEqual([{ pipeline_id: 'p1', pipeline_name: 'api', stage_name: 'Test', flaky_runs: 3, runs: 10, flake_pct: 30, flaky_actions: ['unit'], last_flaked: 'T' }]);
    const [category] = drivers.errorPatterns as Array<Record<string, unknown>>;
    expect(category).toEqual({ category: 'test-failure', occurrences: 7, affected_pipelines: 2, last_seen: 'T', patterns: [{ errorPattern: expect.stringMatching(CUT), occurrences: 5 }] });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('a refused flaky / error report is a structured unavailable beside the rest', async () => {
    reporting.get.mockImplementation(async (path: unknown) => {
      if (String(path).includes('flaky') || String(path).includes('error-patterns')) throw new Error(`GET ${String(path)} -> 503`);
      return { data: {} };
    });
    const out = await run('inspect_dora_drivers', {});
    const drivers = out.drivers as Record<string, unknown>;
    expect(drivers.flakyStages).toEqual({ unavailable: expect.objectContaining({ kind: 'error' }) });
    expect(drivers.errorPatterns).toEqual({ unavailable: expect.objectContaining({ kind: 'error' }) });
  });
});

describe('diagnose_installs — upgrade, warnings and blocks are shaped', () => {
  it('recommends the upgrade VERSION (never "[object Object]"), caps the changelog and shapes warnings + blocks', async () => {
    plugin.get.mockResolvedValue({
      data: {
        installs: [{
          id: 'i1',
          publisherHandle: 'acme',
          name: 'scan',
          resolvedVersion: '1.2.0',
          status: 'active',
          advisories: [{ id: 'a1', severity: 'high', summary: 'RCE' }],
          upgrade: { version: '2.0.0', breaking: true, changelog: `see token=${SECRET} ` + 'c'.repeat(5000), vulnDelta: { newCritical: 0, newHigh: 1, extra: 'dropped' }, internal: 'dropped' },
          warnings: [
            { code: 'PLUGIN_DEPRECATED', severity: 'warning', message: 'm'.repeat(2000), details: { x: 1 } },
            { code: 'SOMETHING_NEW', severity: 'info', message: 'not relayed' },
          ],
          blocked: { reason: 'advisory', message: `blocked by advisory password=${SECRET} ` + 'b'.repeat(2000), details: 'dropped' },
        }],
      },
    });
    const out = await run('diagnose_installs');
    expect(out.recommendation).toEqual(['acme/scan: 1.2.0 → 2.0.0']);
    const [install] = out.installs as Array<Record<string, unknown>>;
    const upgrade = install!.upgrade as Record<string, unknown>;
    expect(Object.keys(upgrade).sort()).toEqual(['breaking', 'changelog', 'version', 'vulnDelta']);
    expect(upgrade.vulnDelta).toEqual({ newCritical: 0, newHigh: 1 });
    expect(String(upgrade.changelog)).toMatch(CUT);
    expect(String(upgrade.changelog).length).toBeLessThan(400);
    expect(install!.warnings).toEqual([{ code: 'PLUGIN_DEPRECATED', severity: 'warning', message: expect.stringMatching(CUT) }]);
    const blocked = install!.blocked as Record<string, unknown>;
    expect(Object.keys(blocked).sort()).toEqual(['message', 'reason']);
    expect(blocked.reason).toBe('advisory');
    expect(String(blocked.message)).toMatch(CUT);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('an install with no upgrade and no block reads null for both', async () => {
    plugin.get.mockResolvedValue({ data: { installs: [{ id: 'i1', publisherHandle: 'a', name: 'b', advisories: [], upgrade: null, blocked: null, warnings: [] }] } });
    const out = await run('diagnose_installs');
    const [install] = out.installs as Array<Record<string, unknown>>;
    expect(install!.upgrade).toBeNull();
    expect(install!.blocked).toBeNull();
    expect(install!.warnings).toEqual([]);
  });
});

describe('diagnose_installs — inherited installs and long advisory lists', () => {
  it('says which installs are the parent org\'s, and caps one install\'s advisories at MAX_ROWS', async () => {
    const advisories = Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, severity: 'high', summary: 'RCE', fixedVersion: `1.${i}.0` }));
    plugin.get.mockResolvedValue({
      data: {
        installs: [
          { id: 'i1', publisherHandle: 'acme', name: 'scan', resolvedVersion: '1.0.0', status: 'active', inherited: true, advisories },
          { id: 'i2', publisherHandle: 'acme', name: 'lint', resolvedVersion: '1.0.0', status: 'active', advisories: [] },
        ],
      },
    });
    const out = await run('diagnose_installs');
    const [install] = out.installs as Array<Record<string, unknown>>;
    expect(install!.inherited).toBe(true);
    expect((install!.advisories as unknown[]).length).toBe(20);
    // The fix still accounts for every advisory, not only the ones listed.
    expect(install!.clearedBy).toBe('1.29.0');
  });
});

describe('inspect_pipeline — the deploy registration', () => {
  it('is allowlisted like inspect_pipeline_deploy: no stack name, the identity mismatch only as a flag', async () => {
    pipeline.get.mockResolvedValueOnce({
      data: {
        pipeline: { id: 'p1', orgId: 'org-own', pipelineName: 'api' },
        registration: { registered: true, lastDeployed: '2026-12-03T00:00:00.000Z', stackName: 'api-stack-internal', region: 'us-east-1', hasEvents: true, identityMismatch: { expected: 'exp-name', actual: 'act-name' }, extra: 'dropped' },
      },
    });
    const out = await run('inspect_pipeline', { id: 'p1' });
    expect(out.registration).toEqual({ registered: true, lastDeployed: '2026-12-03T00:00:00.000Z', region: 'us-east-1', hasEvents: true, identityMismatch: true });
  });
});

describe('untrusted text converges on asUntrusted (R6)', () => {
  it('list_pipelines and inspect_pipeline mask and cap descriptions with the [CUT] marker, not a quoted JSON string', async () => {
    pipeline.get.mockResolvedValueOnce({ data: { pipelines: [{ id: 'p1', pipelineName: 'api', description: `deploy token=${SECRET} ` + 'd'.repeat(400) }], pagination: { hasMore: false } } });
    const list = await run('list_pipelines');
    const [row] = list.pipelines as Array<Record<string, unknown>>;
    expect(String(row!.description)).toMatch(CUT);
    expect(String(row!.description).startsWith('"')).toBe(false);
    expect(JSON.stringify(list)).not.toContain(SECRET);

    pipeline.get.mockResolvedValueOnce({ data: { pipeline: { id: 'p1', description: 'e'.repeat(3000), keywords: ['k'.repeat(500)] } } });
    const one = await run('inspect_pipeline', { id: 'p1' });
    const doc = one.pipeline as Record<string, unknown>;
    expect(String(doc.description)).toMatch(CUT);
    expect(String((doc.keywords as unknown[])[0])).toMatch(CUT);
  });

  it('a failed build job\'s error is masked and capped with the [CUT] marker', async () => {
    plugin.get.mockImplementation(async (path: unknown) => (String(path) === '/plugins/queue/triage'
      ? { data: { groups: [{ category: 'c', samples: [{ id: 's', error: 'q'.repeat(3000) }] }] } }
      : { data: { jobs: [{ id: 'j1', pluginName: 'p', error: `push failed password=${SECRET} ` + 'w'.repeat(3000) }] } }));
    const out = await run('inspect_plugin_build');
    const [job] = out.failedJobs as Array<Record<string, unknown>>;
    expect(String(job!.error)).toMatch(CUT);
    const sample = ((out.triage as { groups: Array<{ samples: Array<{ error: string }> }> }).groups[0]!).samples[0]!;
    expect(sample.error).toMatch(CUT);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});
