// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The remediation drafts' scope and shaping, driven through `remediationTools`
 * directly: an install the org only inherits is not the org's to change, and
 * text a publisher or rule author wrote (an advisory summary, a rule name) is
 * masked and capped (rule R6). Secrets are built in code.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { remediationTools } = await import('../src/services/tools/remediation.js');

const SECRET = 'x'.repeat(24);
const INSTALL = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const RULE = '1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const ENTITY = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
const CUT = /\[CUT: \d+ more characters\]$/;

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let plugin: Client;
let compliance: Client;

beforeEach(() => {
  plugin = client();
  compliance = client();
});

type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
function run(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const deps = { orgId: 'org-own', plugin, compliance, profile: { parentOrgId: 'org-parent' } } as never;
  return (remediationTools(deps) as unknown as Record<string, { execute: Exec }>)[name]!.execute(input);
}

const install = (over: Record<string, unknown> = {}) => ({
  id: INSTALL,
  publisherHandle: 'acme',
  name: 'scan',
  status: 'active',
  versionPolicy: 'minor',
  pinnedVersion: null,
  resolvedVersion: '1.0.0',
  pendingChange: null,
  needsApproval: true,
  advisories: [],
  ...over,
});

describe('propose_install_change', () => {
  it('declines an install the org only inherits from its parent', async () => {
    plugin.get.mockResolvedValue({ data: { installs: [install({ inherited: true })] } });
    const out = await run('propose_install_change', { installId: INSTALL, version: '1.1.0' });
    expect(out).toMatchObject({ kind: 'install-change-request', error: expect.stringContaining('parent organization') });
    expect(out).not.toHaveProperty('commit');
  });

  it('masks and caps the summary of each advisory the change clears', async () => {
    plugin.get.mockResolvedValue({ data: { installs: [install({ advisories: [{ id: 'a1', severity: 'high', summary: `token=${SECRET} ` + 's'.repeat(2000), fixedVersion: '1.1.0' }] })] } });
    const out = await run('propose_install_change', { installId: INSTALL, version: '1.1.0' });
    expect(out).toMatchObject({ kind: 'install-change-request', target: 'acme/scan' });
    const [cleared] = out.clears as Array<Record<string, string>>;
    expect(cleared!.summary).toMatch(CUT);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});

describe('propose_compliance_exemption', () => {
  it('masks and caps the rule\'s name wherever the card names it', async () => {
    compliance.get.mockResolvedValue({ data: { rule: { id: RULE, orgId: 'org-own', name: `rule token=${SECRET} ` + 'r'.repeat(1000), isActive: true, severity: 'error' } } });
    const out = await run('propose_compliance_exemption', { ruleId: RULE, entityType: 'pipeline', entityId: ENTITY, reason: 'vendor fix pending' });
    expect(out).toMatchObject({ kind: 'compliance-exemption-request' });
    expect(String(out.target)).toMatch(CUT);
    expect(String(out.target).length).toBeLessThan(300);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});
