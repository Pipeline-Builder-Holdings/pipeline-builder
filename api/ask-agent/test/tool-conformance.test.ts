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
 *        scoped `own-org` / `own-and-parent` puts none of them in its result;
 *  - inputs: every bound and enum of its input schema is a catalog bound it
 *        does not loosen, or an Ask-local cap with its reason
 *        (helpers/tool-input-bounds.ts).
 *
 * The tools that predate the rules may be listed below as EXCEPTIONS, each with
 * its reason; a new tool may not (the last test holds that).
 */

import { jest, describe, it, expect } from '@jest/globals';
import { ALL_FEATURE_FLAGS, ASK_TOOLS, askTool, isValidPermission } from '@pipeline-builder/api-core';

import {
  aiCoreWithIdentityTool, CANARY, EXTRA_INPUT_TOOLS, FOREIGN_CANARY, FOREIGN_ORG, harnessDeps, recordingClients, routeOf, sampleInputs, SECRET, universalReply,
  type Answer, type RecordedCall, type Route, type ToolEntry,
} from './helpers/tool-harness.js';
import { inputConstraints, inputProblem, inputRules } from './helpers/tool-input-bounds.js';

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
const { AUDIT_TARGETS, REQUEST_DECIDERS } = await import('../src/services/tools/platform-reads.js');

const permsOf = (r: Route): Set<string> => new Set((r.permissions ?? []).flatMap((g) => g.permissions));
const featuresOf = (r: Route): Set<string> => new Set(r.features ?? []);
const intersect = (sets: Array<Set<string>>): Set<string> => sets.reduce((a, b) => new Set([...a].filter((x) => b.has(x))));

/** Every structured `unavailable` a result carries: its own, and each top-level leg's (how the metrics read it). */
function unavailablesIn(output: unknown): Array<Record<string, unknown>> {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return [];
  const of = (v: unknown) => {
    const u = v && typeof v === 'object' && !Array.isArray(v) ? (v as { unavailable?: unknown }).unavailable : undefined;
    return u && typeof u === 'object' ? [u as Record<string, unknown>] : [];
  };
  return [...of(output), ...Object.values(output).flatMap(of)];
}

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

type Check = 'description' | 'calls' | 'throws' | 'unavailable' | 'passthrough' | 'secret' | 'size' | 'scope' | 'inputs';

/** Pre-rule tools excused from a check, with why. Never a new tool (see the last test). */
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
  // A draft the apply route refuses: no exception may ever be added here.
  inputs: {},
  size: {
    inspect_pipeline: 'pre-rule: the whole pipeline document (see passthrough); the 32k model-result cap is its backstop',
  },
};

interface Run { name: string; input: unknown; calls: RecordedCall[]; output?: unknown; modelText?: string; threw?: unknown }

/** Run one tool entry with one input, recording its forwarded calls into `run.calls`. */
async function runEntry(run: Run, entry: ToolEntry): Promise<Run> {
  try {
    run.output = await entry.execute(run.input, {});
    const model = entry.toModelOutput!({ output: run.output });
    run.modelText = typeof model.value === 'string' ? model.value : JSON.stringify(model.value);
  } catch (err) {
    run.threw = err;
  }
  return run;
}

/** Build every tool against `answer` and run each with each of its sample inputs (bar the tools `skip` names). */
async function runAll(answer: Answer, skip: (name: string) => boolean = () => false): Promise<Run[]> {
  let current: RecordedCall[] = [];
  const clients = recordingClients({ push: (c: RecordedCall) => current.push(c) } as unknown as RecordedCall[], () => answer);
  const tools = buildAgentTools(harnessDeps(clients) as never) as unknown as Record<string, ToolEntry>;
  const runs: Run[] = [];
  for (const [name, entry] of Object.entries(tools)) {
    if (skip(name)) continue;
    for (const input of sampleInputs(name, entry.inputSchema)) {
      current = [];
      runs.push(await runEntry({ name, input, calls: current }, entry));
    }
  }
  return runs;
}

/** Run ONE tool with one input against `answer`. */
async function runOne(name: string, input: unknown, answer: Answer): Promise<Run> {
  const calls: RecordedCall[] = [];
  const tools = buildAgentTools(harnessDeps(recordingClients(calls, () => answer)) as never) as unknown as Record<string, ToolEntry>;
  return runEntry({ name, input, calls }, tools[name]!);
}

const excused = (check: Check, name: string) => Object.hasOwn(EXCEPTIONS[check], name);
const names = (runs: Run[]) => [...new Set(runs.map((r) => r.name))].sort();
/**
 * Whether some run of `name` ANSWERED — no throw, outcome `ok` — without one
 * forwarded call. An input the tool refuses (`error`, `unavailable`: "pass id
 * or name") is no answer, so it cannot excuse a tool from declaring its gate.
 */
const answersWithoutReading = (name: string): boolean => ok.some((r) => r.name === name && r.calls.length === 0 && !r.threw && toolResultOutcome(r.output).outcome === 'ok');

const ok = await runAll(async () => universalReply(3, 50));
/**
 * Every peer answers with ANOTHER tenant's rows (what an RLS-bypassing
 * superadmin read can return) — except the public catalog (`/public/*`), whose
 * listings belong to their publishers' orgs by design (scope `catalog` data).
 */
const foreign = await runAll(async (call) => (call.path.startsWith('/public/') ? universalReply(3, 50) : universalReply(3, 50, FOREIGN_ORG)));
/**
 * The large fixture, run by every tool the size check holds. A tool excused from
 * it returns the reply whole, and every list key of a 400-row, 4000-character
 * reply together is more than a string can hold: its size is measured on `ok`.
 */
const big = await runAll(async () => universalReply(400, 4000), (name) => excused('size', name));
const FAILURES: Array<[string, () => unknown]> = [
  ['403', () => new DownstreamError('GET /x -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'audit:read' })],
  ['404', () => new DownstreamError('GET /x -> 404', 404)],
  ['429', () => new DownstreamError('GET /x -> 429', 429, 'RATE_LIMIT_EXCEEDED', { retryAfterSec: 30 })],
  ['500', () => new DownstreamError('GET /x -> 500', 500)],
  ['ECONNREFUSED', () => new PeerTransportError('GET /x -> unreachable', 'unreachable')],
];
/** The runs whose peers answered, labelled as {@link failed}'s are. */
const answered: Array<readonly [string, Run[]]> = [['answered', ok], ['foreign rows', foreign], ['large', big]];
const failed = await Promise.all(FAILURES.map(async ([label, make]) => [label, await runAll(async () => { throw make(); })] as const));

/**
 * Every bound and enum of every built tool's input (the `inputs` check), and the
 * rule each one is held to.
 */
function allInputConstraints() {
  const tools = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({}))) as never) as unknown as Record<string, ToolEntry>;
  return Object.entries(tools).flatMap(([name, t]) => inputConstraints(name, t.inputSchema as never));
}
const INPUT_RULES = inputRules({ AUDIT_TARGETS, REQUEST_DECIDERS });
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
  size: () => [...ok, ...big].filter((r) => !r.threw)
    .map((r) => [r.name, (JSON.stringify(r.output ?? null) ?? '').length] as const)
    .filter(([, n]) => n > MODEL_RESULT_MAX_CHARS)
    .map(([n, len]) => [n, `${len} characters`]),
  // A run that throws is left out of every other check, so a throw on a reply that
  // ANSWERED (e.g. a result too large to serialise) is a violation too, not a skip.
  throws: () => [...answered, ...failed].flatMap(([label, runs]) => runs.filter((r) => r.threw).map((r): [string, string] => [r.name, `${label}: ${(r.threw as Error).message}`])),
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
  inputs: () => allInputConstraints()
    .map((c): [string, string | null] => [c.tool, inputProblem(c, INPUT_RULES[c.key])])
    .filter((v): v is [string, string] => v[1] !== null),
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
      const routes = ok.filter((r) => r.name === name).flatMap((r) => r.calls).map(routeOf).filter((r): r is Route => r !== undefined);
      if (routes.length === 0) continue;
      const common = intersect(routes.map(permsOf));
      const commonFeatures = intersect(routes.map(featuresOf));
      const declared = TOOL_META[name]?.requires;
      // A tool that ANSWERS some input without reading anything is useful to a caller
      // who lacks its legs' gates, so it need not declare them — each such leg then
      // reports its own refusal instead (the next test).
      const free = answersWithoutReading(name);
      if (!free && common.size > 0 && !(declared?.permission && common.has(declared.permission))) {
        problems.push(`${name}: every route requires one of [${[...common].join(', ')}] — declare it`);
      }
      if (declared?.permission && !routes.some((r) => permsOf(r).has(declared.permission!))) {
        problems.push(`${name}: declares ${declared.permission}, which no route it calls requires`);
      }
      if (!free && commonFeatures.size > 0 && !(declared?.feature && commonFeatures.has(declared.feature))) {
        problems.push(`${name}: every route requires plan feature [${[...commonFeatures].join(', ')}] — declare it`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('a leg gated by a permission/feature the tool does not declare reports its own refusal (forbidden/plan, naming it)', async () => {
    const problems: string[] = [];
    let legs = 0;
    for (const name of all) {
      if (askTool(name)?.role === 'propose') continue;
      const declared = TOOL_META[name]?.requires;
      for (const run of ok.filter((r) => r.name === name)) {
        for (const call of run.calls) {
          const route = routeOf(call);
          if (!route) continue;
          const perms = permsOf(route);
          const feature = [...featuresOf(route)].find((f) => f !== declared?.feature);
          const permission = declared?.permission && perms.has(declared.permission) ? undefined : [...perms][0];
          if (!permission && !feature) continue;
          legs++;
          // Refuse ONLY this leg, as the route's own gate would; every other leg answers.
          const refusal = permission
            ? new DownstreamError(`GET ${call.path} -> 403`, 403, 'INSUFFICIENT_PERMISSIONS', { permission })
            : new DownstreamError(`GET ${call.path} -> 403`, 403, 'INSUFFICIENT_PERMISSIONS', { feature });
          const refused = await runOne(name, run.input, async (c) => {
            if (c.service === call.service && c.method === call.method && c.path === call.path) throw refusal;
            return universalReply(3, 50);
          });
          const want = permission ? { kind: 'forbidden', permission } : { kind: 'plan', feature };
          const said = unavailablesIn(refused.output).some((u) => Object.entries(want).every(([k, v]) => u[k] === v));
          if (refused.threw || !said) problems.push(`${name} ${JSON.stringify(run.input)}: ${call.service} ${call.method} ${route.path} refused ${JSON.stringify(want)} — not reported`);
        }
      }
    }
    expect(legs).toBeGreaterThan(0);
    expect([...new Set(problems)]).toEqual([]);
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
  it('no throw: a client answering (small, foreign or large rows) or refusing (403/404/429/500/unreachable)', () => {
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

describe('every tool input agrees with the catalog', () => {
  it('each bound and enum is a catalog bound it does not loosen, or an Ask-local cap with its reason', () => {
    expect(unexcused('inputs')).toEqual([]);
  });

  it('every rule in the bounds table names a bound some tool still has', () => {
    const present = new Set(allInputConstraints().map((c) => c.key));
    expect(Object.keys(INPUT_RULES).filter((key) => !present.has(key))).toEqual([]);
  });

  it('no exception is ever granted for inputs: a draft must fit the route that applies it', () => {
    expect(EXCEPTIONS.inputs).toEqual({});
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
