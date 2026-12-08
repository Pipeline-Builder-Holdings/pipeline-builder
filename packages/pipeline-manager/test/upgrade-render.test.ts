// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The self-upgrade renderer (src/upgrade/template-options.ts, bundled through
 * src/upgrade/render-entry.ts): from nothing but a live stack's parameters it
 * must produce EXACTLY the template setup-account would have deployed for the
 * same install — for every option combination, whether the parameters come
 * straight from accountStackParameters or back from DescribeStacks (where an
 * omitted parameter reads as its template default).
 */

import { describe, expect, it } from '@jest/globals';
import { RENDER_PROTOCOL, renderAccountTemplate, templateOptionsFromParameters } from '../src/upgrade/template-options.js';
import { DEFAULT_WAF_RATE_LIMIT, accountStackParameters, buildAccountTemplate, loadAccountBaseTemplate, type AccountStackParamsInput } from '../src/utils/account-template.js';

const base = loadAccountBaseTemplate();
const toMap = (kv: string[]) => Object.fromEntries(kv.map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
/** What DescribeStacks reports: every template parameter, the default where none was passed. */
const asDeployed = (params: Record<string, string>) => {
  const out: Record<string, string> = {};
  for (const [k, p] of Object.entries(base.Parameters as Record<string, { Default?: unknown }>)) {
    if (k in params) out[k] = params[k]!;
    else if (p.Default !== undefined) out[k] = String(p.Default);
  }
  return out;
};

const regionsSets = [['us-east-1'], ['us-east-1', 'eu-west-2']];
const prefixSets = [['pipeline-builder-'], ['team-a-', 'team-b-'], ['*']];
const entry = [
  { apiGateway: false },
  { apiGateway: true },
  { apiGateway: true, allowIps: ['203.0.113.0/24', '198.51.100.7/32'] },
  { apiGateway: true, allowIps: ['203.0.113.0/24'], waf: false },
  { apiGateway: true, wafRateLimit: 500 },
];
const parts = [
  { runner: true, reporting: true },
  { runner: true, reporting: false, deploy: { registryPullHost: 'registry.example.com', registryCredentialSecretName: 'pipeline-builder/org-1/registry-push' } },
  { runner: false, reporting: true, dora: true },
];

const plans: AccountStackParamsInput[] = [];
for (const regions of regionsSets) {
  for (const prefixes of prefixSets) {
    for (const e of entry) {
      for (const p of parts) {
        plans.push({
          regions,
          prefixes,
          ...e,
          ...p,
          runnerId: '7d1f0c3e-1111-4222-8333-944455556666',
          orgId: 'org-1',
          platformBaseUrl: 'https://api.example.com',
          version: '6.5.25',
          reportingSecretName: 'pipeline-builder/org-1/reporting',
          renewSecretNames: ['pipeline-builder/org-1/runner'],
        });
      }
    }
  }
}

describe('renderAccountTemplate(accountStackParameters(plan))', () => {
  it.each(plans.map((p, i) => [i, p] as const))('#%i equals buildAccountTemplate(plan) (raw and as-deployed parameters)', (_i, plan) => {
    const want = buildAccountTemplate(plan, base);
    const raw = toMap(accountStackParameters(plan));
    for (const parameters of [raw, asDeployed(raw)]) {
      const out = renderAccountTemplate({ protocol: RENDER_PROTOCOL, parameters }, base);
      expect(out.protocol).toBe(RENDER_PROTOCOL);
      expect(out.template).toEqual(want);
    }
  });
});

describe('templateOptionsFromParameters', () => {
  it('reads regions, prefixes, the entry point and its allowlist / WAF settings', () => {
    expect(templateOptionsFromParameters({
      AllowedRegions: 'us-east-1,eu-west-2',
      AllowedPipelinePrefixes: 'a-,b-',
      EntryPoint: 'api-gateway',
      AllowedIps: '203.0.113.0/24',
      EnableWaf: 'false',
      WafRateLimit: '900',
    })).toEqual({ regions: ['us-east-1', 'eu-west-2'], prefixes: ['a-', 'b-'], apiGateway: true, allowIps: ['203.0.113.0/24'], waf: false, wafRateLimit: 900 });
    expect(templateOptionsFromParameters({ AllowedRegions: 'us-east-1', AllowedPipelinePrefixes: '*', EntryPoint: 'function-url' }))
      .toEqual({ regions: ['us-east-1'], prefixes: ['*'], apiGateway: false });
  });

  it('reads the AllowedIps template default (the deny-all placeholder) as no allowlist', () => {
    expect(templateOptionsFromParameters({ AllowedRegions: 'us-east-1', AllowedPipelinePrefixes: 'a-', EntryPoint: 'api-gateway', AllowedIps: '255.255.255.255/32' }).allowIps).toEqual([]);
    expect(templateOptionsFromParameters({ AllowedRegions: 'us-east-1', AllowedPipelinePrefixes: 'a-', EntryPoint: 'api-gateway' }).wafRateLimit).toBe(DEFAULT_WAF_RATE_LIMIT);
  });

  it('reads EnableSelfUpgrade=true as a self-upgrade render, so an allowlist the boundary cannot fit is refused (UPGRADE_RENDER_FAILED), never rendered over IAM\'s quota', () => {
    const params = { AllowedRegions: 'us-east-1', AllowedPipelinePrefixes: 'a-', EntryPoint: 'function-url' };
    expect(templateOptionsFromParameters({ ...params, EnableSelfUpgrade: 'true' })).toEqual({ regions: ['us-east-1'], prefixes: ['a-'], apiGateway: false, selfUpgrade: true });
    expect(templateOptionsFromParameters({ ...params, EnableSelfUpgrade: 'false' })).toEqual({ regions: ['us-east-1'], prefixes: ['a-'], apiGateway: false });
    const tooMany = Array.from({ length: 40 }, (_, i) => `${'p'.repeat(40)}${i}-`).join(',');
    expect(() => renderAccountTemplate({ protocol: RENDER_PROTOCOL, parameters: { ...params, AllowedPipelinePrefixes: tooMany, EnableSelfUpgrade: 'true' } }, base))
      .toThrow(/connector boundary/);
  });

  it('throws when the regions or prefixes are missing', () => {
    expect(() => templateOptionsFromParameters({ AllowedPipelinePrefixes: 'a-' })).toThrow(/AllowedRegions/);
    expect(() => templateOptionsFromParameters({ AllowedRegions: 'us-east-1' })).toThrow(/AllowedPipelinePrefixes/);
  });
});

describe('renderAccountTemplate input', () => {
  it('refuses another protocol or a malformed parameter map', () => {
    expect(() => renderAccountTemplate({ protocol: 2, parameters: {} }, base)).toThrow(/protocol/);
    expect(() => renderAccountTemplate({ protocol: RENDER_PROTOCOL, parameters: { AllowedRegions: 7 } }, base)).toThrow(/parameters/);
    expect(() => renderAccountTemplate(null, base)).toThrow();
  });
});
