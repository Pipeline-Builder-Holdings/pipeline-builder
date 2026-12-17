// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * One conformance suite over EVERY tool `buildAgentTools` returns (Ask tool
 * rule R7). Each tool is run with sample inputs synthesised from its own zod
 * schema against recording clients for every peer, so a tool added later is
 * held to the rules without anyone writing a test for it:
 *
 *  - R5  it has a declaration (`TOOL_META`: scope + requires), its description
 *        fits in 600 characters, and a declared permission/feature matches what
 *        the routes it calls really require (the generated route tables);
 *  - R1  it only READS: GET, or a named dry-run/validate/draft route;
 *  - R4  one run makes at most 3 forwarded calls, and its own result stays
 *        under the model-result cap with large fixtures;
 *  - R2  it never throws when a client refuses (403/404/429/500/unreachable),
 *        and says so as a structured `unavailable`;
 *  - R3  a record is never passed through (canary fields, planted at the top
 *        and inside every nested object, stay out) and a code-built secret
 *        never reaches the model's copy (`toModelOutput`);
 *  - R6  its declared scope holds: served another tenant's rows, a tool
 *        scoped `own-org` / `own-and-parent` puts none of them in its result.
 *
 * The tools that predate the rules may be listed below as EXCEPTIONS, each with
 * its reason; a new tool may not (the last test holds that).
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest, describe, it, expect } from '@jest/globals';
import { ALL_FEATURE_FLAGS, ASK_TOOLS, askTool, isValidPermission } from '@pipeline-builder/api-core';

import {
  aiCoreWithIdentityTool, CANARY, EXTRA_INPUT_TOOLS, FOREIGN_CANARY, FOREIGN_ORG, harnessDeps, recordingClients, routeMatches, sampleInputs, SECRET, universalReply,
  type Answer, type RecordedCall, type Route, type ToolEntry,
} from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { buildAgentTools, MODEL_RESULT_MAX_CHARS, TOOL_META } = await import('../src/services/agent-tools.js');
const { DownstreamError, PeerTransportError } = await import('../src/services/downstream-error.js');
const { toolResultOutcome } = await import('../src/services/ai-metrics.js');
const { complianceToolMeta } = await import('../src/services/tools/compliance.js');
const { createToolMeta } = await import('../src/services/tools/create.js');
const { diagnoseToolMeta } = await import('../src/services/tools/diagnose.js');
const { editToolMeta } = await import('../src/services/tools/edits.js');
const { orgSettingsToolMeta } = await import('../src/services/tools/org-settings.js');
const { remediationToolMeta } = await import('../src/services/tools/remediation.js');

const here = dirname(fileURLToPath(import.meta.url));
const tableDir = resolve(here, '../../../frontend/src/generated/route-table');
const tables = new Map<string, Route[]>();
const servedBy = (service: string): Route[] => {
  if (!tables.has(service)) tables.set(service, JSON.parse(readFileSync(resolve(tableDir, `${service}.json`), 'utf8')) as Route[]);
  return tables.get(service)!;
};
const routeOf = (c: RecordedCall): Route | undefined => servedBy(c.service)
  .filter((r) => routeMatches(r, c.method, c.path))
  .sort((a, b) => (a.path.match(/:/g)?.length ?? 0) - (b.path.match(/:/g)?.length ?? 0))[0];

/** The tools that predate rules R1-R7 — the only ones an exception may name. */
const PRE_RULE_TOOLS: ReadonlySet<string> = new Set(Object.keys({
  ...diagnoseToolMeta, ...complianceToolMeta, ...createToolMeta, ...editToolMeta, ...orgSettingsToolMeta, ...remediationToolMeta,
}));

/**
 * The only POSTs a tool may send (R1): dry-runs, validators and delegated
 * DRAFT generators — none stores anything. `service POST /route`.
 */
const NON_WRITING_POSTS: Readonly<Record<string, string>> = {
  'compliance POST /compliance/validate/pipeline/dry-run': 'policy dry-run: records nothing, notifies nobody',
  'compliance POST /compliance/validate/plugin/dry-run': 'policy dry-run: records nothing, notifies nobody',
  'pipeline POST /pipelines/validate': 'the create/update validator, run without saving',
  'pipeline POST /pipelines/generate': 'delegated draft generation: returns a draft, saves nothing',
  'pipeline POST /pipelines/generate/from-url': 'delegated draft generation from a repository: returns a draft',
  'pipeline POST /pipelines/analyze/from-url': 'repository analysis for a plugin draft: returns facts, saves nothing',
  'plugin POST /plugins/generate': 'delegated draft generation: returns a draft, saves nothing',
  'pipeline POST /pipeline-templates/:id/instantiate': 'renders a template into a pipeline DRAFT; saves nothing',
};

type Check = 'description' | 'calls' | 'throws' | 'unavailable' | 'passthrough' | 'secret' | 'size' | 'scope';

/** Pre-rule tools excused from a check, with why. Never a new tool (see the last test). */
const DRAFT_SIZE = 'pre-rule: a draft is returned whole so the card can render and apply it; the 32k model-result cap is its backstop';
const DRAFT_SECRET = 'pre-rule: a draft is the generator\'s own output, shown whole on the card; its secrets are placeholdered by key (redactForModel), '
  + 'and masking its free text would have the model re-propose masked text';
const EXCEPTIONS: Readonly<Record<Check, Readonly<Record<string, string>>>> = {
  description: {
    propose_pipeline_edit: 'pre-rule: names every field the edit may and may not touch, which the model must see',
    propose_org_settings: 'pre-rule: enumerates the proposable settings and every refused security setting, which the model must see',
  },
  calls: {
    inspect_dora_drivers: 'pre-rule: DORA, its trend, the failure legs and build health, read in parallel',
    propose_pipeline: 'pre-rule: the delegated generation, then its compliance dry-run, the validator and the identity read',
  },
  throws: {},
  unavailable: {},
  passthrough: {
    inspect_pipeline: 'pre-rule: returns the whole pipeline document by design — the edit tools diff against it and restore placeholdered secrets from it',
  },
  secret: {
    inspect_pipeline: 'pre-rule: the whole document, secrets placeholdered by key (redactForModel); its free text is the org\'s own pipeline definition',
    propose_pipeline: DRAFT_SECRET,
    propose_pipeline_from_repo: DRAFT_SECRET,
    propose_plugin: DRAFT_SECRET,
    propose_pipeline_from_template: DRAFT_SECRET,
  },
  // Tenancy: no exception may ever be added here.
  scope: {},
  size: {
    inspect_pipeline: 'pre-rule: the whole pipeline document (see passthrough); the 32k model-result cap is its backstop',
    check_compliance: 'pre-rule: returns the checked draft beside the verdict; the 32k model-result cap is its backstop',
    propose_pipeline: DRAFT_SIZE,
    propose_pipeline_from_repo: DRAFT_SIZE,
    propose_plugin: DRAFT_SIZE,
    propose_pipeline_from_template: DRAFT_SIZE,
  },
};

interface Run { name: string; input: unknown; calls: RecordedCall[]; output?: unknown; modelText?: string; threw?: unknown }

/** Build every tool against `answer` and run each with each of its sample inputs. */
async function runAll(answer: Answer): Promise<Run[]> {
  let current: RecordedCall[] = [];
  const clients = recordingClients({ push: (c: RecordedCall) => current.push(c) } as unknown as RecordedCall[], () => answer);
  const tools = buildAgentTools(harnessDeps(clients) as never) as unknown as Record<string, ToolEntry>;
  const runs: Run[] = [];
  for (const [name, entry] of Object.entries(tools)) {
    for (const input of sampleInputs(name, entry.inputSchema)) {
      current = [];
      const run: Run = { name, input, calls: current };
      try {
        run.output = await entry.execute(input, {});
        const model = entry.toModelOutput!({ output: run.output });
        run.modelText = typeof model.value === 'string' ? model.value : JSON.stringify(model.value);
      } catch (err) {
        run.threw = err;
      }
      runs.push(run);
    }
  }
  return runs;
}

const excused = (check: Check, name: string) => Object.hasOwn(EXCEPTIONS[check], name);
const names = (runs: Run[]) => [...new Set(runs.map((r) => r.name))].sort();

const ok = await runAll(async () => universalReply(3, 50));
/**
 * Every peer answers with ANOTHER tenant's rows (what an RLS-bypassing
 * superadmin read can return) — except the public catalog (`/public/*`), whose
 * listings belong to their publishers' orgs by design (scope `catalog` data).
 */
const foreign = await runAll(async (call) => (call.path.startsWith('/public/') ? universalReply(3, 50) : universalReply(3, 50, FOREIGN_ORG)));
const big = await runAll(async () => universalReply(400, 4000));
const FAILURES: Array<[string, () => unknown]> = [
  ['403', () => new DownstreamError('GET /x -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'audit:read' })],
  ['404', () => new DownstreamError('GET /x -> 404', 404)],
  ['429', () => new DownstreamError('GET /x -> 429', 429, 'RATE_LIMIT_EXCEEDED', { retryAfterSec: 30 })],
  ['500', () => new DownstreamError('GET /x -> 500', 500)],
  ['ECONNREFUSED', () => new PeerTransportError('GET /x -> unreachable', 'unreachable')],
];
const failed = await Promise.all(FAILURES.map(async ([label, make]) => [label, await runAll(async () => { throw make(); })] as const));

/**
 * The tools that break each check, IGNORING the exceptions (`tool: what`). A
 * check passes when every violator is excused; an exception is stale when its
 * tool no longer violates (the last describe holds both).
 */
const VIOLATIONS: Readonly<Record<Check, () => Array<[string, string]>>> = {
  description: () => {
    const tools = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({}))) as never) as unknown as Record<string, ToolEntry>;
    return Object.entries(tools).filter(([, t]) => t.description.length > 600).map(([n, t]) => [n, `${t.description.length} characters`]);
  },
  calls: () => ok.filter((r) => r.calls.length > 3).map((r) => [r.name, `${r.calls.length} calls`]),
  size: () => big.filter((r) => !r.threw)
    .map((r) => [r.name, (JSON.stringify(r.output ?? null) ?? '').length] as const)
    .filter(([, n]) => n > MODEL_RESULT_MAX_CHARS)
    .map(([n, len]) => [n, `${len} characters`]),
  throws: () => failed.flatMap(([label, runs]) => runs.filter((r) => r.threw).map((r): [string, string] => [r.name, `${label}: ${(r.threw as Error).message}`])),
  unavailable: () => failed.flatMap(([label, runs]) => runs
    .filter((r) => !r.threw && r.calls.some((c) => c.method === 'GET'))
    .filter((r) => toolResultOutcome(r.output).outcome === 'ok')
    .map((r): [string, string] => [r.name, `${label}: read nothing and said nothing`])),
  // Every canary field carries CANARY, so its value is the tell (a key name like
  // `email` can legitimately label something else, e.g. the email switch).
  passthrough: () => ok.filter((r) => !r.threw && JSON.stringify(r.output ?? null).includes(CANARY)).map((r) => [r.name, 'a canary value']),
  secret: () => [...ok, ...big].filter((r) => !r.threw && r.modelText?.includes(SECRET)).map((r) => [r.name, 'the code-built secret']),
  scope: () => foreign
    .filter((r) => ['own-org', 'own-and-parent'].includes(TOOL_META[r.name]?.scope ?? ''))
    .filter((r) => !r.threw && JSON.stringify(r.output ?? null).includes(FOREIGN_CANARY))
    .map((r) => [r.name, `another organization's row (${TOOL_META[r.name]!.scope})`]),
};

/** `check`'s violators no exception excuses, one line per tool. */
const unexcused = (check: Check): string[] => [...new Set(VIOLATIONS[check]().filter(([n]) => !excused(check, n)).map(([n, what]) => `${n}: ${what}`))];

describe('every tool is declared (R5)', () => {
  const all = names(ok);

  it('runs every tool (each schema yields a sample input)', () => {
    const tools = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({}))) as never);
    expect(all).toEqual(Object.keys(tools).sort());
    expect(all.length).toBeGreaterThan(30);
  });

  it('every tool has a ToolMeta with a scope, and every ToolMeta names a tool', () => {
    expect(Object.keys(TOOL_META).sort()).toEqual(all);
    for (const [name, meta] of Object.entries(TOOL_META)) {
      expect([name, ['own-org', 'own-and-parent', 'catalog', 'none'].includes(meta.scope)]).toEqual([name, true]);
      if (meta.requires?.permission) expect([name, isValidPermission(meta.requires.permission)]).toEqual([name, true]);
      if (meta.requires?.feature) expect([name, (ALL_FEATURE_FLAGS as readonly string[]).includes(meta.requires.feature)]).toEqual([name, true]);
      if (meta.requires?.service) expect([name, ['billing'].includes(meta.requires.service)]).toEqual([name, true]);
    }
  });

  it('every tool the harness runs an extra input for exists', () => {
    for (const name of EXTRA_INPUT_TOOLS) expect([name, all.includes(name)]).toEqual([name, true]);
  });

  it('api-core ASK_TOOLS (the panel\'s and the metrics\' list) names exactly the tools built', () => {
    expect(Object.keys(ASK_TOOLS).sort()).toEqual(all);
  });

  it('every description fits in 600 characters', () => {
    expect(unexcused('description')).toEqual([]);
  });

  it('a read tool\'s declared permission/feature is what EVERY route it calls requires (route tables)', () => {
    const problems: string[] = [];
    for (const name of all) {
      if (askTool(name)?.role === 'propose') continue; // drafts are offered without the apply permission, by design
      const runs = ok.filter((r) => r.name === name);
      const calls = runs.flatMap((r) => r.calls);
      if (calls.length === 0) continue;
      // A tool that answers some inputs without any forwarded read (explain_capability:
      // only its plan topic reads billing's preview, a leg that reports for itself)
      // is useful without that leg's gate, so it need not declare it.
      const someRunReadsNothing = runs.some((r) => r.calls.length === 0);
      const routes = calls.map(routeOf).filter((r): r is Route => r !== undefined);
      const permsOf = (r: Route) => new Set((r.permissions ?? []).flatMap((g) => g.permissions));
      const common = routes.map(permsOf).reduce((a, b) => new Set([...a].filter((p) => b.has(p))));
      const commonFeatures = routes.map((r) => new Set(r.features ?? [])).reduce((a, b) => new Set([...a].filter((f) => b.has(f))));
      const declared = TOOL_META[name]?.requires;
      if (!someRunReadsNothing && common.size > 0 && !(declared?.permission && common.has(declared.permission))) {
        problems.push(`${name}: every route requires one of [${[...common].join(', ')}] — declare it`);
      }
      if (declared?.permission && !routes.some((r) => permsOf(r).has(declared.permission!))) {
        problems.push(`${name}: declares ${declared.permission}, which no route it calls requires`);
      }
      if (!someRunReadsNothing && commonFeatures.size > 0 && !(declared?.feature && commonFeatures.has(declared.feature))) {
        problems.push(`${name}: every route requires plan feature [${[...commonFeatures].join(', ')}] — declare it`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('every tool only reads, within budget (R1, R4)', () => {
  it('sends GET, or a named non-writing POST (dry-run, validator, draft generator)', () => {
    const writes = ok.flatMap((r) => r.calls.filter((c) => c.method !== 'GET').map((c) => {
      const route = routeOf(c);
      const key = `${c.service} ${c.method} ${route?.path ?? c.path}`;
      return Object.hasOwn(NON_WRITING_POSTS, key) ? null : `${r.name}: ${key}`;
    })).filter((x): x is string => x !== null);
    expect([...new Set(writes)]).toEqual([]);
  });

  it('makes at most 3 forwarded calls per run', () => {
    expect(unexcused('calls')).toEqual([]);
  });

  it('caps its own result: under the model-result cap with 400-row, 4000-char fixtures', () => {
    expect(unexcused('size')).toEqual([]);
  });
});

describe('every tool fails as data, never as a throw (R2)', () => {
  it('a client refusing (403/404/429/500/unreachable): no throw', () => {
    expect(unexcused('throws')).toEqual([]);
  });

  it('a client refusing: a tool that read something says so — `unavailable`, or a declined draft', () => {
    expect(unexcused('unavailable')).toEqual([]);
  });
});

describe('every tool shapes what it returns (R3)', () => {
  it('never passes a record through: no canary field\'s value in the result', () => {
    expect(unexcused('passthrough')).toEqual([]);
  });

  it('the model\'s copy never carries the code-built secret', () => {
    expect(unexcused('secret')).toEqual([]);
  });
});

describe('every tool keeps to its declared scope (R6)', () => {
  it('served another organization\'s rows, an own-org / own-and-parent tool returns none of them', () => {
    expect(unexcused('scope')).toEqual([]);
  });

  it('no exception is ever granted for scope: it is tenancy', () => {
    expect(EXCEPTIONS.scope).toEqual({});
  });
});

describe('the exceptions', () => {
  it('name only tools that predate the rules, and only tools that exist', () => {
    const all = new Set(names(ok));
    for (const [check, byTool] of Object.entries(EXCEPTIONS)) {
      for (const [name, reason] of Object.entries(byTool)) {
        expect([check, name, PRE_RULE_TOOLS.has(name), all.has(name), reason.length > 10]).toEqual([check, name, true, true, true]);
      }
    }
  });

  it('none is stale: each excuses a tool that really breaks its check (a fixed tool loses its exception)', () => {
    const stale = (Object.keys(EXCEPTIONS) as Check[]).flatMap((check) => {
      const violators = new Set(VIOLATIONS[check]().map(([n]) => n));
      return Object.keys(EXCEPTIONS[check]).filter((name) => !violators.has(name)).map((name) => `${check}: ${name}`);
    });
    expect(stale).toEqual([]);
  });
});
