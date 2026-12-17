// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The shared result shapes (tools/shapes.ts) and what the older diagnosis and
 * create tools return through them: the quota headroom both quota readers
 * report, an advisory's summary (a publisher's text) masked and capped, a
 * template's inputs cut with the cut said, and the notification diagnosis
 * stating only what it read.
 */

import { jest, describe, it, expect } from '@jest/globals';

import { aiCoreWithIdentityTool, FULL_PROFILE, harnessDeps, recordingClients, type Answer, type RecordedCall } from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { listingRef, quotaHeadroom } = await import('../src/services/tools/shapes.js');
const { compareVersions, lookupWarnings, ownerOf, unavailableText } = await import('../src/services/tools/shapes.js');
const { SYSTEM_ORG_ID } = await import('@pipeline-builder/api-core');
const { diagnoseTools } = await import('../src/services/tools/diagnose.js');
const { createTools } = await import('../src/services/tools/create.js');
const { editTools } = await import('../src/services/tools/edits.js');
const { remediationTools } = await import('../src/services/tools/remediation.js');
const { complianceTools } = await import('../src/services/tools/compliance.js');
const { DownstreamError } = await import('../src/services/downstream-error.js');

/** A peer failure whose message names the method and path — text that must never reach the model. */
const failed = (status: number, path = '/x') => new DownstreamError(`GET ${path} -> ${status}`, status, status === 403 ? 'INSUFFICIENT_PERMISSIONS' : undefined, status === 403 ? { permission: 'pipelines:read' } : undefined);
/** Every peer route failing with `status`. */
const allFail = (status: number) => Object.fromEntries(['/'].map((k) => [k, failed(status)]));
/** No method/path/status text of a peer's error survived into `out`. */
const noPeerText = (out: unknown) => expect(JSON.stringify(out)).not.toMatch(/ -> |GET \/|POST \//);

/** A secret-shaped value, built in code. */
const SECRET = 'x'.repeat(24);

type Exec = { execute: (input: unknown, opts: unknown) => Promise<Record<string, unknown>> };

/** The tools of one module over recording clients that answer `byPath[path-prefix]`. */
function toolsOf(build: (deps: never) => unknown, byPath: Record<string, unknown>, profile: unknown = FULL_PROFILE) {
  const calls: RecordedCall[] = [];
  const answer: Answer = async (call) => {
    const key = Object.keys(byPath).sort((a, b) => b.length - a.length).find((k) => call.path.startsWith(k));
    if (key === undefined) throw new Error(`unrouted ${call.path}`);
    const v = byPath[key];
    if (v instanceof Error) throw v;
    return v;
  };
  const deps = harnessDeps(recordingClients(calls, () => answer), profile);
  return build(deps as never) as Record<string, Exec>;
}

describe('quotaHeadroom', () => {
  it('shapes every dimension and names the ones with at most a tenth of their limit left', () => {
    const out = quotaHeadroom({
      quota: {
        tier: 'pro',
        quotas: {
          aiCalls: { limit: 100, used: 90, remaining: 10, resetAt: 'r' },
          apiCalls: { limit: 100, used: 89, remaining: 11 },
          plugins: { limit: -1, used: 5, remaining: -1 },
          seats: { unlimited: true, limit: 0, remaining: 0 },
        },
      },
    });
    expect(out.tier).toBe('pro');
    expect(out.dimensions.map((d) => d.type)).toEqual(['aiCalls', 'apiCalls', 'plugins', 'seats']);
    expect(out.dimensions[0]).toEqual({ type: 'aiCalls', limit: 100, used: 90, remaining: 10, unlimited: false, resetAt: 'r' });
    expect(out.atRisk).toEqual(['aiCalls']);
  });

  it('accepts the bare quota and an empty answer', () => {
    expect(quotaHeadroom({ tier: 'free', quotas: {} })).toEqual({ tier: 'free', dimensions: [], atRisk: [] });
    expect(quotaHeadroom(undefined)).toEqual({ tier: null, dimensions: [], atRisk: [] });
  });
});

describe('listingRef', () => {
  it('is publisher/name, never "undefined"', () => {
    expect(listingRef({ publisherHandle: 'acme', name: 'lint' })).toBe('acme/lint');
    expect(listingRef({})).toBe('/');
  });
});

describe('ownerOf (the one scope helper)', () => {
  const deps = { orgId: 'Org-1', profile: { parentOrgId: 'org-parent' } } as never;
  it('labels own and parent rows (case-insensitive), drops any other org, keeps a row with no org unlabelled', () => {
    expect(ownerOf('org-1', deps)).toBe('your-org');
    expect(ownerOf('ORG-PARENT', deps)).toBe('parent-org');
    expect(ownerOf('org-other', deps)).toBeNull();
    expect(ownerOf(undefined, deps)).toBeUndefined();
  });
  it('own-only drops the parent; the system org is in scope only when asked for', () => {
    expect(ownerOf('org-parent', deps, { parent: false })).toBeNull();
    expect(ownerOf(SYSTEM_ORG_ID, deps)).toBeNull();
    expect(ownerOf(SYSTEM_ORG_ID, deps, { system: true })).toBe('platform');
  });
});

describe('compareVersions (one definition)', () => {
  it('SemVer order, any version above a non-version, else string order', () => {
    expect(['1.9.0', '1.10.0', '1.0.0-rc.1', 'latest', '1.0.0'].sort(compareVersions)).toEqual(['latest', '1.0.0-rc.1', '1.0.0', '1.9.0', '1.10.0']);
  });
});

describe('lookupWarnings', () => {
  it('keeps only the codes asked for, masks and caps the message, never the rest of the warning', () => {
    const out = lookupWarnings([
      { code: 'VULN_KEV', severity: 'critical', message: `kev token=${SECRET}`, findings: [{ id: 'CVE-1' }] },
      { code: 'UNSCANNED', severity: 'warning', message: 'M'.repeat(5000) },
      { code: 'OTHER', message: 'x' },
      'not a warning',
    ], (code) => code !== 'OTHER');
    expect(out.map((w) => w.code)).toEqual(['VULN_KEV', 'UNSCANNED']);
    expect(JSON.stringify(out)).not.toMatch(/CVE-1|findings/);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(String(out[1]!.message)).toMatch(/\[CUT: \d+ more characters\]$/);
  });
});

describe('unavailableText', () => {
  it('is the kind\'s own wording when the unavailable carries no message, plus the permission it named', () => {
    expect(unavailableText({ kind: 'not_found' })).toMatch(/^Not found/);
    expect(unavailableText({ kind: 'forbidden', permission: 'audit:read' })).toMatch(/^You do not have permission.*\(needs audit:read\)$/);
    expect(unavailableText({ kind: 'error', message: 'Our own sentence.' })).toBe('Our own sentence.');
  });
});

describe('check_quota_headroom', () => {
  it('reports the shared headroom under its own keys', async () => {
    const tools = toolsOf(diagnoseTools, { '/quotas': { data: { quota: { tier: 'pro', quotas: { aiCalls: { limit: 10, used: 10, remaining: 0 } } } } } });
    expect(await tools.check_quota_headroom!.execute({}, {})).toEqual({
      tier: 'pro',
      quotas: [{ type: 'aiCalls', limit: 10, used: 10, remaining: 0, unlimited: false, resetAt: null }],
      atRisk: ['aiCalls'],
    });
  });
});

describe('diagnose_installs', () => {
  it('masks and caps an advisory summary — a publisher wrote it', async () => {
    const tools = toolsOf(diagnoseTools, {
      '/plugins/installs': { data: { installs: [{ id: 'i1', publisherHandle: 'acme', name: 'lint', resolvedVersion: '1.0.0', status: 'active', advisories: [{ id: 'a1', severity: 'high', summary: `RCE via password=${SECRET} ${'y'.repeat(2000)}`, fixedVersion: '1.1.0' }] }] } },
    });
    const out = await tools.diagnose_installs!.execute({}, {});
    const [install] = out.installs as Array<{ listing: string; advisories: Array<{ summary: string }> }>;
    expect(install!.listing).toBe('acme/lint');
    const summary = install!.advisories[0]!.summary;
    expect(summary).toContain('RCE via');
    expect(summary).not.toContain(SECRET);
    expect(summary).toContain('[CUT:');
    expect(summary.length).toBeLessThan(400);
  });
});

describe('diagnose_notifications', () => {
  it('states no instance billing switch: the caller profile guesses "on" when platform could not be read', async () => {
    const tools = toolsOf(diagnoseTools, {
      '/observability/alert-destinations': { data: { destinations: [] } },
      '/plugins/security-notifications': { data: { preferences: {} } },
      '/compliance/notification-preferences': { data: { preference: {} } },
    }, { ...FULL_PROFILE, emailEnabled: null });
    const out = await tools.diagnose_notifications!.execute({}, {});
    expect(out.platform).not.toHaveProperty('billingEnabled');
    expect(out.platform).toMatchObject({ email: 'enabled', emailAuthoritative: true });
  });
});

describe('list_templates', () => {
  it('says how many inputs it did not show, so a filled or edited template does not lose them', async () => {
    const inputs = Array.from({ length: 35 }, (_, i) => ({ name: `in${i}`, type: 'string', required: i === 34 }));
    const tools = toolsOf(createTools, { '/pipeline-templates': { data: { templates: [{ id: 't1', name: 'big', description: 'd', inputs }, { id: 't2', name: 'small', inputs: inputs.slice(0, 2) }] } } });
    const out = await tools.list_templates!.execute({}, {});
    const [big, small] = out.templates as Array<{ inputs: unknown[]; inputsNotShown?: number }>;
    expect(big!.inputs).toHaveLength(30);
    expect(big!.inputsNotShown).toBe(5);
    expect(small!.inputs).toHaveLength(2);
    expect(small).not.toHaveProperty('inputsNotShown');
  });
});

describe('a refused or failed read is structured, never thrown, never the peer\'s text', () => {
  it.each(['list_pipelines', 'inspect_pipeline'])('%s', async (name) => {
    const tools = toolsOf(diagnoseTools, allFail(403));
    const out = await tools[name]!.execute(name === 'inspect_pipeline' ? { id: 'p1' } : {}, {});
    expect(out.unavailable).toMatchObject({ kind: 'forbidden', permission: 'pipelines:read' });
    noPeerText(out);
  });

  it('list_templates', async () => {
    const out = await toolsOf(createTools, allFail(500)).list_templates!.execute({}, {});
    expect(out.unavailable).toMatchObject({ kind: 'error' });
    noPeerText(out);
  });

  it('every diagnosis leg', async () => {
    const tools = toolsOf(diagnoseTools, allFail(503));
    const run = await tools.inspect_pipeline_run!.execute({ pipelineId: 'p1' }, {});
    expect(run.unavailable).toMatchObject({ kind: 'unreachable' });
    const quota = await tools.check_quota_headroom!.execute({}, {});
    expect(quota.unavailable).toMatchObject({ kind: 'unreachable' });
    const notify = await tools.diagnose_notifications!.execute({}, {});
    expect(notify.alertDestinations).toEqual({ unavailable: expect.objectContaining({ kind: 'unreachable' }) });
    for (const out of [run, quota, notify, await tools.inspect_dora_drivers!.execute({ pipelineId: 'p1' }, {}), await tools.inspect_plugin_build!.execute({ pluginId: 'pl1' }, {}), await tools.diagnose_installs!.execute({}, {})]) noPeerText(out);
  });

  it.each([
    ['propose_pipeline', { prompt: 'a node build' }],
    ['propose_plugin', { prompt: 'a linter' }],
    ['propose_plugin_from_repo', { gitUrl: 'https://github.com/acme/app' }],
    ['propose_pipeline_from_template', { templateId: 't1', project: 'app' }],
  ])('%s declines the draft instead of throwing', async (name, input) => {
    const out = await toolsOf(createTools, allFail(500))[name]!.execute(input, {});
    expect(out.error).toEqual(expect.stringContaining('No draft was generated'));
    noPeerText(out);
  });

  it('the edit and remediation tools decline with our wording', async () => {
    const edit = await toolsOf(editTools, allFail(404)).propose_pipeline_edit!.execute({ id: 'p1', changes: { description: 'x' } }, {});
    expect(edit.error).toContain('Could not read the current pipeline');
    noPeerText(edit);
    const remediation = toolsOf(remediationTools, allFail(403));
    const install = await remediation.propose_install_change!.execute({ installId: 'i1', version: '1.0.0' }, {});
    expect(install.error).toContain('Could not read');
    noPeerText(install);
    const exemption = await remediation.propose_compliance_exemption!.execute({ ruleId: '00000000-0000-4000-8000-000000000001', entityType: 'pipeline', entityId: '00000000-0000-4000-8000-000000000002', reason: 'why' }, {});
    expect(exemption.error).toContain('Could not read');
    noPeerText(exemption);
  });

  it('a compliance dry-run that failed says so in our words', async () => {
    const out = await toolsOf(complianceTools, allFail(503)).check_compliance!.execute({ target: 'plugin', attributes: { name: 'x' } }, {});
    expect(out.compliance).toMatchObject({ checked: false });
    noPeerText(out);
  });
});
