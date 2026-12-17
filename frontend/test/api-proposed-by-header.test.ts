// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Rule 6's provenance, on the wire.
 *
 * `proposal-commit.ts` passes `{ proposalToken }` (the signed token ask-agent
 * issued with the draft) to the api client; these tests assert what the client
 * then PUTS ON THE REQUEST — the `X-PB-Proposed-By` header carrying the shared
 * constant AND the `X-PB-Proposal-Token` header carrying that token, always as a
 * pair — for every route an Ask draft can commit through, and nothing at all
 * for an ordinary call.
 *
 * Headers rather than body fields is the whole design: the assertions below
 * check `init.headers`, and each one also checks the JSON body is untouched, so
 * a future "simplification" that folds provenance into the payload fails here.
 */

import { describe, expect, it, jest } from '@jest/globals';
import {
  ASK_AGENT_PROPOSER, ASK_PROPOSAL_COMMIT_ROUTES, ASK_PROPOSAL_TOKEN_HEADER, ASK_PROPOSED_BY_HEADER, askProposalRouteKey,
} from '@pipeline-builder/api-core/ask-proposals';
import { ApiCore } from '@/lib/api/core';
import { complianceApi } from '@/lib/api/domains/compliance';
import { pipelineTemplatesApi } from '@/lib/api/domains/pipeline-templates';
import { pipelinesApi } from '@/lib/api/domains/pipelines';
import { pluginInstallsApi } from '@/lib/api/domains/plugin-installs';
import { pluginsApi } from '@/lib/api/domains/plugins';
import { reportingApi } from '@/lib/api/domains/reporting';
import { stakeholderReportsApi } from '@/lib/api/domains/stakeholder-reports';
import { at } from './helpers/at';

type Call = { path: string; init?: RequestInit };

/** A core that records requests but uses the REAL header builder. */
function fakeCore() {
  const calls: Call[] = [];
  const core = {
    request: jest.fn(async (path: string, init?: RequestInit) => { calls.push({ path, init }); return { success: true, data: {} }; }),
    // Not a re-implementation: the production method itself, so a change to the
    // header names or values is a failure here rather than a silent divergence.
    proposedByHeader: ApiCore.prototype.proposedByHeader,
  };
  return { core: core as unknown as ApiCore, calls };
}

// Built in code: a token-shaped literal is the kind of string a secret scanner flags.
const TOKEN = ['h', 'p', 's'].map((s) => s.repeat(12)).join('.');
const AGENT = { proposalToken: TOKEN } as const;
const PAIR = { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: TOKEN };

/** Header names are case-insensitive on the wire; compare them that way. */
function lowerKeys(h: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries((h ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
}

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Every write the Ask confirm path can make, by the api method it calls. */
const WRITES: Array<{ name: string; call: (api: any, opts?: unknown) => Promise<unknown> }> = [
  { name: 'createPipeline', call: (a, o) => a.pipelines.createPipeline({ project: 'p', organization: 'o', props: {} }, o) },
  { name: 'updatePipeline', call: (a, o) => a.pipelines.updatePipeline('p1', { pipelineName: 'x' }, o) },
  { name: 'deployGeneratedPlugin', call: (a, o) => a.plugins.deployGeneratedPlugin({ name: 'n', version: '1', dockerfile: 'FROM x' }, o) },
  { name: 'updatePlugin', call: (a, o) => a.plugins.updatePlugin('pl1', { description: 'x' }, o) },
  { name: 'updatePluginSecurityNotifications', call: (a, o) => a.plugins.updatePluginSecurityNotifications({ notifyRescan: false }, o) },
  { name: 'createPipelineTemplate', call: (a, o) => a.templates.createPipelineTemplate({ name: 't', props: {} }, o) },
  { name: 'updatePipelineTemplate', call: (a, o) => a.templates.updatePipelineTemplate('t1', { name: 't2' }, o) },
  { name: 'putReportingSettings', call: (a, o) => a.reporting.putReportingSettings({ incidentWindowHours: 48 }, o) },
  { name: 'createReportDefinition', call: (a, o) => a.stakeholder.createReportDefinition({ name: 'r', template: 'weekly_delivery', cadence: 'weekly', scope: { kind: 'org' } }, o) },
  { name: 'updateReportDefinition', call: (a, o) => a.stakeholder.updateReportDefinition('d1', { name: 'r2', expectedUpdatedAt: '2026-12-01T10:00:00.000Z' }, o) },
  { name: 'updateComplianceNotificationPreference', call: (a, o) => a.compliance.updateComplianceNotificationPreference({ emailEnabled: true }, o) },
  { name: 'createExemption', call: (a, o) => a.compliance.createExemption({ ruleId: 'r1', entityType: 'pipeline', entityId: 'p1', reason: 'x' }, o) },
  { name: 'updatePluginInstall', call: (a, o) => a.installs.updatePluginInstall('i1', { version: '2.0.0' }, o) },
  { name: 'requestInstallChange', call: (a, o) => a.installs.requestInstallChange('i1', { version: '2.0.0' }, o) },
];

function apis(core: ApiCore) {
  return {
    pipelines: pipelinesApi(core),
    plugins: pluginsApi(core),
    templates: pipelineTemplatesApi(core),
    reporting: reportingApi(core),
    compliance: complianceApi(core),
    stakeholder: stakeholderReportsApi(core),
    installs: pluginInstallsApi(core),
  };
}

/** `'PUT /pipelines/:id'` → a matcher for the browser's `/api/pipelines/p1`. */
function routeMatcher(route: string): RegExp {
  return new RegExp(`^/api${route.replace(/:[a-zA-Z]+/g, '[^/]+')}$`);
}

describe('proposedByHeader', () => {
  it('builds the proposer and the signed token as one pair, or nothing at all', () => {
    const build = ApiCore.prototype.proposedByHeader;
    expect(lowerKeys(build(AGENT))).toEqual(PAIR);
    expect(build({ proposalToken: '' })).toEqual({});
    expect(build()).toEqual({});
  });

  it('offers no way to name a different proposer, or to send the proposer without a token', () => {
    // The one argument is the token: there is no free-text path from a caller to
    // the proposer's value, and no flag that sends it on its own.
    expect(ApiCore.prototype.proposedByHeader.length).toBeLessThanOrEqual(1);
    // @ts-expect-error — the old boolean marker is not an option any more.
    expect(ApiCore.prototype.proposedByHeader({ proposedByAgent: true })).toEqual({});
  });
});

describe('the provenance headers on every Ask-committable write', () => {
  for (const { name, call } of WRITES) {
    it(`${name} sends both when the write is an agent draft`, async () => {
      const { core, calls } = fakeCore();
      await call(apis(core), AGENT);
      expect(calls).toHaveLength(1);
      expect(lowerKeys(at(calls, 0).init?.headers)).toEqual(PAIR);
      // It is NOT in the payload — that is the point of using headers.
      const sent = String(at(calls, 0).init?.body ?? '');
      expect(sent).not.toContain('proposedBy');
      expect(sent).not.toContain(ASK_AGENT_PROPOSER);
      expect(sent).not.toContain(TOKEN);
    });

    it(`${name} sends nothing for an ordinary call`, async () => {
      const { core, calls } = fakeCore();
      await call(apis(core));
      expect(calls).toHaveLength(1);
      expect((at(calls, 0).init?.headers ?? {}) as Record<string, string>).toEqual({});
    });
  }

  it('covers exactly the routes a proposal token can be signed for', async () => {
    // The table the server's verifier checks against: every row is reached by
    // one of the writes above, and every write above lands on a row.
    const rows = Object.values(ASK_PROPOSAL_COMMIT_ROUTES).flat();
    const reached = new Set<string>();
    for (const { name, call } of WRITES) {
      const { core, calls } = fakeCore();
      await call(apis(core), AGENT);
      const { path, init } = at(calls, 0);
      // A literal route wins over a parameterized one, as Express mounts them
      // (`/plugins/security-notifications` before `/plugins/:id`).
      const matching = rows.filter((r) => r.method === init?.method && routeMatcher(r.route).test(path));
      const row = matching.find((r) => !r.entityParam) ?? matching[0];
      expect({ name, row: row ? askProposalRouteKey(row.method, row.route) : 'none' }).not.toEqual({ name, row: 'none' });
      if (row) reached.add(askProposalRouteKey(row.method, row.route));
    }
    expect([...reached].sort()).toEqual(rows.map((r) => askProposalRouteKey(r.method, r.route)).sort());
  });
});
