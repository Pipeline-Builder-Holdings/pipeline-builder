// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The tool-choice eval's CI half, deterministic and model-free:
 *
 *  - every tool in api-core ASK_TOOLS is expected by at least one case in
 *    test/ask-tool-eval-cases.ts (a tool added later fails here, by name, until
 *    it has one);
 *  - every page in api-core ASK_PAGES is asked from by at least one case, and a
 *    case asked from a page expects a tool that page's hint names for its caller;
 *  - for each case, the REAL tool builder offers that caller every tool the case
 *    expects, withholds every tool it names as hidden (and the caller profile
 *    names it), and offers propose tools by the caller's requirements only;
 *  - the live runner's parts (scoring, the recorded result, the fixture write,
 *    the Platform-model preflight) behave, with a fake model.
 *
 * Whether the model actually PICKS the right tool is the live eval's question
 * (the `eval-live` task, test/tool-eval-live.ts), which needs the Platform model.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jest, describe, it, expect } from '@jest/globals';
import { ASK_PAGE_CONTEXTS, ASK_TOOLS, askTool } from '@pipeline-builder/api-core';

import { ASK_TOOL_EVAL_CASES } from './ask-tool-eval-cases.js';
import { EVERY_GRANT, FINGERPRINT_FIXTURE, promptFingerprint } from './helpers/prompt-fingerprint.js';
import {
  caseKeys, contextFor, evalDeps, EvalSetupError, firstCallOf, liveEvalSchema, modelVisibleTools, NO_PLATFORM_MODEL, NO_PROPOSE, notOffered, profileFor,
  requireCurrentFixture, requirePlatformModel, runLiveEval, scoreFirstCall, toolsWithoutCase, unknownTools, writeLiveEval, type LiveEval, type ToolEvalCase,
} from './helpers/tool-eval.js';
import { aiCoreWithIdentityTool, harnessDeps, recordingClients } from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { buildAgentTools, hiddenTools, TOOL_META, unmetRequirement } = await import('../src/services/agent-tools.js');
const { AGENT_SYSTEM } = await import('../src/services/agent-prompt.js');
const { callerProfileBlock, pageContextLine } = await import('../src/services/caller-profile.js');

const CATALOG = Object.keys(ASK_TOOLS);
const PROPOSE_TOOLS = CATALOG.filter((t) => askTool(t)?.role === 'propose');

/** What the real builder offers, and hides, for a case's caller. */
function offeringFor(c: ToolEvalCase): { offered: string[]; hidden: Map<string, string> } {
  const profile = profileFor(c.caller);
  const built = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({})), profile) as never);
  return { offered: Object.keys(built), hidden: new Map(hiddenTools({ profile }).map((h) => [h.name, h.needs])) };
}

const label = (c: ToolEvalCase): string => `"${c.question}"${c.page ? ` on ${c.page}` : ''}`;

describe('the tool-choice eval cases', () => {
  it('expect every tool in api-core ASK_TOOLS at least once', () => {
    const missing = toolsWithoutCase(ASK_TOOL_EVAL_CASES, CATALOG);
    if (missing.length) {
      throw new Error(`No tool-choice eval case expects ${missing.join(', ')}: add a case to test/ask-tool-eval-cases.ts whose expect.tools names it.`);
    }
  });

  it('name only catalog tools, ask each question once, and give an entity only with a page', () => {
    expect(ASK_TOOL_EVAL_CASES.flatMap((c) => unknownTools(c).map((t) => `${label(c)}: ${t}`))).toEqual([]);
    const questions = ASK_TOOL_EVAL_CASES.map((c) => c.question);
    expect(questions.filter((q, i) => questions.indexOf(q) !== i)).toEqual([]);
    expect(ASK_TOOL_EVAL_CASES.filter((c) => c.entityId && !c.page).map(label)).toEqual([]);
  });

  it('ask at least one question from every page Ask knows', () => {
    const asked = new Set(ASK_TOOL_EVAL_CASES.map((c) => c.page));
    expect(ASK_PAGE_CONTEXTS.filter((p) => !asked.has(p))).toEqual([]);
  });

  it('asked from a page, a tools case expects a tool that page\'s hint names for its caller', () => {
    const misses = ASK_TOOL_EVAL_CASES.flatMap((c) => {
      const context = contextFor(c);
      if (!context || !('tools' in c.expect)) return [];
      const line = pageContextLine(context, hiddenTools({ profile: profileFor(c.caller) }));
      const named = /Most relevant on this page: (.+)\.$/.exec(line)?.[1]?.split(', ') ?? [];
      return c.expect.tools.some((t) => named.includes(t)) ? [] : [`${label(c)}: the hint names ${named.join(', ') || 'nothing'}`];
    });
    expect(misses).toEqual([]);
  });

  it('are about fifty, and include questions no tool can do', () => {
    expect(ASK_TOOL_EVAL_CASES.length).toBeGreaterThanOrEqual(45);
    expect(ASK_TOOL_EVAL_CASES.filter((c) => 'noPropose' in c.expect).length).toBeGreaterThanOrEqual(4);
  });
});

describe.each(ASK_TOOL_EVAL_CASES.map((c) => [label(c), c] as const))('offering for %s', (_name, c) => {
  const { offered, hidden } = offeringFor(c);

  it('offers every tool the case expects', () => {
    const expected: readonly string[] = 'tools' in c.expect ? c.expect.tools : [];
    expect(expected.filter((t) => !offered.includes(t)).map((t) => `${t} is not offered (needs ${hidden.get(t) ?? '?'})`)).toEqual([]);
  });

  it('withholds every tool the case names as hidden, and tells the model what each needs', () => {
    const wrong = (c.hidden ?? []).filter((t) => offered.includes(t) || !hidden.has(t));
    expect(wrong.map((t) => `${t} ${offered.includes(t) ? 'is offered' : 'is missing from the caller profile\'s hidden list'}`)).toEqual([]);
  });

  it('offers a propose tool exactly when the caller meets its requirements, and names the rest as hidden', () => {
    const profile = profileFor(c.caller);
    const leaks = PROPOSE_TOOLS.flatMap((t) => {
      const needs = unmetRequirement(TOOL_META[t]!, profile);
      if (needs === undefined) return offered.includes(t) ? [] : [`${t} is usable but not offered`];
      if (offered.includes(t)) return [`${t} is offered though the caller lacks ${needs}`];
      return hidden.get(t) === needs ? [] : [`${t} is hidden without "${needs}" in the caller profile`];
    });
    expect(leaks).toEqual([]);
  });
});

describe('scoring one first tool call', () => {
  const tools: ToolEvalCase = { question: 'q', caller: { permissions: [], features: [] }, expect: { tools: ['inspect_pipeline', 'propose_pipeline_edit'] } };
  const noPropose: ToolEvalCase = { question: 'q', caller: { permissions: [], features: [] }, expect: { noPropose: true } };

  it('a tools case is right only when the first call is one of its tools', () => {
    expect(scoreFirstCall(tools, 'inspect_pipeline')).toBe(true);
    expect(scoreFirstCall(tools, 'propose_pipeline_edit')).toBe(true);
    expect(scoreFirstCall(tools, 'list_pipelines')).toBe(false);
    expect(scoreFirstCall(tools, null)).toBe(false);
  });

  it('a noPropose case is right on no call, a read or a docs lookup, and wrong on any propose tool', () => {
    expect(scoreFirstCall(noPropose, null)).toBe(true);
    expect(scoreFirstCall(noPropose, 'answer_how_to')).toBe(true);
    expect(scoreFirstCall(noPropose, 'list_pipelines')).toBe(true);
    for (const t of PROPOSE_TOOLS) expect(scoreFirstCall(noPropose, t)).toBe(false);
  });

  it('a call to a tool the caller is not offered, or to no catalog tool, is wrong for every case', () => {
    expect(scoreFirstCall(noPropose, notOffered('usage_spend'))).toBe(false);
    expect(scoreFirstCall(noPropose, 'delete_pipeline')).toBe(false);
    expect(scoreFirstCall(tools, notOffered('inspect_pipeline'))).toBe(false);
  });

  it('reads the first tool call of a step, marking one to a tool that was not offered', () => {
    const offered = { inspect_pipeline: {}, list_pipelines: {} };
    expect(firstCallOf([], offered)).toBeNull();
    expect(firstCallOf(undefined, offered)).toBeNull();
    expect(firstCallOf([{ toolName: 'list_pipelines' }, { toolName: 'inspect_pipeline' }], offered)).toBe('list_pipelines');
    expect(firstCallOf([{ toolName: 'usage_spend' }], offered)).toBe(notOffered('usage_spend'));
    expect(firstCallOf([{ toolName: 'toString' }], offered)).toBe(notOffered('toString'));
  });

  it('describes the caller with the role the case gives, a member by default', () => {
    expect(profileFor({ permissions: [], features: [] }).role).toBe('member');
    expect(profileFor({ role: 'admin', permissions: [], features: [] }).role).toBe('admin');
  });

  it('counts a case toward its expected tools, or toward noPropose', () => {
    expect(caseKeys(tools)).toEqual(['inspect_pipeline', 'propose_pipeline_edit']);
    expect(caseKeys(noPropose)).toEqual([NO_PROPOSE]);
  });

  it('asks a case with its page, and its entity when it has one', () => {
    expect(contextFor(tools)).toBeUndefined();
    expect(contextFor({ ...tools, page: 'reports' })).toEqual({ page: 'reports' });
    expect(contextFor({ ...tools, page: 'pipeline', entityId: 'e' })).toEqual({ page: 'pipeline', entityId: 'e' });
  });
});

describe('a live run with a fake model', () => {
  const caller = { permissions: [], features: [] } as const;
  const cases: ToolEvalCase[] = [
    { question: 'a', caller, expect: { tools: ['list_pipelines'] } },
    { question: 'b', caller, expect: { tools: ['inspect_pipeline', 'list_pipelines'] } },
    { question: 'c', caller, expect: { noPropose: true } },
  ];

  it('passes a case only when every run is right, and reports accuracy per tool and overall', async () => {
    const answers: Record<string, Array<string | null>> = { a: ['list_pipelines', 'list_pipelines', 'list_pipelines'], b: ['inspect_pipeline', 'answer_how_to', 'inspect_pipeline'], c: [null, 'answer_how_to', null] };
    const score = await runLiveEval({ cases, runs: 3, concurrency: 2, firstToolCall: async (c, run) => answers[c.question]![run]! });
    expect(score).toEqual({
      runsPerCase: 3,
      cases: 3,
      passed: 2,
      accuracy: 0.6667,
      perTool: {
        inspect_pipeline: { cases: 1, passed: 0, accuracy: 0 },
        list_pipelines: { cases: 2, passed: 1, accuracy: 0.5 },
        noPropose: { cases: 1, passed: 1, accuracy: 1 },
      },
      failures: [{ question: 'b', expected: ['inspect_pipeline', 'list_pipelines'], got: ['inspect_pipeline', 'answer_how_to', 'inspect_pipeline'] }],
    });
  });

  it('a propose call fails a noPropose case', async () => {
    const score = await runLiveEval({ cases: [cases[2]!], runs: 2, firstToolCall: async (_c, run) => (run === 1 ? 'propose_pipeline' : null) });
    expect(score.passed).toBe(0);
    expect(score.failures).toEqual([{ question: 'c', expected: ['noPropose (no propose_* call)'], got: [null, 'propose_pipeline'] }]);
  });

  it('asks the model runs x cases times, and reports each case once all its runs are in', async () => {
    const asked: string[] = [];
    const reported: Array<[string, boolean]> = [];
    await runLiveEval({
      cases,
      runs: 3,
      concurrency: 4,
      firstToolCall: async (c) => { asked.push(c.question); return 'list_pipelines'; },
      onCase: (c, got, passed) => { expect(got).toHaveLength(3); reported.push([c.question, passed]); },
    });
    expect(asked.sort()).toEqual(['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c', 'c']);
    expect(reported.sort()).toEqual([['a', true], ['b', true], ['c', true]]);
  });

  it('a failed model call fails the run instead of scoring it wrong', async () => {
    await expect(runLiveEval({ cases, runs: 3, firstToolCall: async () => { throw new Error('ExpiredTokenException'); } })).rejects.toThrow('ExpiredTokenException');
  });

  it('starts no new model call once one has failed', async () => {
    let started = 0;
    const run = runLiveEval({
      cases,
      runs: 3,
      concurrency: 2,
      firstToolCall: async () => {
        started++;
        if (started === 1) throw new Error('ThrottlingException');
        await new Promise((r) => setTimeout(r, 5));
        return 'list_pipelines';
      },
    });
    await expect(run).rejects.toThrow('ThrottlingException');
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toBe(2);
  });

  it('refuses a run count that is not a positive integer', async () => {
    await expect(runLiveEval({ cases, runs: 0, firstToolCall: async () => null })).rejects.toThrow('runs must be a positive integer');
  });
});

describe('recording the live result in the fingerprint fixture', () => {
  const liveEval: LiveEval = {
    version: 'ask-agent@9',
    fingerprint: 'a'.repeat(64),
    model: { provider: 'platform-bedrock', modelId: 'm' },
    runAt: '2026-12-17T10:00:00.000Z',
    runsPerCase: 3,
    cases: 2,
    passed: 1,
    accuracy: 0.5,
    perTool: { list_pipelines: { cases: 1, passed: 1, accuracy: 1 }, noPropose: { cases: 1, passed: 0, accuracy: 0 } },
    failures: [{ question: 'q', expected: ['noPropose (no propose_* call)'], got: ['propose_pipeline', null, null] }],
  };
  const tempFixture = (body: unknown): string => {
    const file = join(mkdtempSync(join(tmpdir(), 'ask-eval-')), 'fixture.json');
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
    return file;
  };

  const recorded = { version: 'ask-agent@9', fingerprint: 'a'.repeat(64) };

  it('adds liveEval and keeps the version and fingerprint as they are', () => {
    const file = tempFixture(recorded);
    writeLiveEval(file, liveEval);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...recorded, liveEval });
    expect(readFileSync(file, 'utf8').endsWith('}\n')).toBe(true);
    expect(readdirSync(join(file, '..'))).toEqual(['fixture.json']);
  });

  it('replaces an earlier liveEval', () => {
    const file = tempFixture({ ...recorded, liveEval: { ...liveEval, accuracy: 0.1 } });
    writeLiveEval(file, liveEval);
    expect((JSON.parse(readFileSync(file, 'utf8')) as { liveEval: LiveEval }).liveEval.accuracy).toBe(0.5);
  });

  it('never writes a malformed result', () => {
    const file = tempFixture(recorded);
    expect(() => writeLiveEval(file, { ...liveEval, accuracy: 1.5 })).toThrow();
    expect(() => writeLiveEval(file, { ...liveEval, fingerprint: 'nope' })).toThrow();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(recorded);
  });

  it('never writes a result beside a fingerprint it did not run against', () => {
    const file = tempFixture({ ...recorded, fingerprint: 'b'.repeat(64) });
    expect(() => writeLiveEval(file, liveEval)).toThrow(EvalSetupError);
    expect(() => writeLiveEval(tempFixture({ ...recorded, version: 'ask-agent@10' }), liveEval)).toThrow(EvalSetupError);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...recorded, fingerprint: 'b'.repeat(64) });
  });

  it('a write that cannot finish leaves the fixture as it was', () => {
    const file = tempFixture(recorded);
    // The sibling the new content is staged in cannot be written.
    mkdirSync(`${file}.${process.pid}.tmp`);
    expect(() => writeLiveEval(file, liveEval)).toThrow();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(recorded);
  });

  it('the shape the fingerprint suite checks refuses an unknown key', () => {
    expect(liveEvalSchema.safeParse(liveEval).success).toBe(true);
    expect(liveEvalSchema.safeParse({ ...liveEval, extra: 1 }).success).toBe(false);
  });

  it('the recorded result must add up: totals, accuracies, failures and runs agree', () => {
    const wrong = (patch: Partial<LiveEval>): boolean => liveEvalSchema.safeParse({ ...liveEval, ...patch }).success;
    expect(wrong({ passed: 3 })).toBe(false);
    expect(wrong({ accuracy: 1 })).toBe(false);
    expect(wrong({ failures: [] })).toBe(false);
    expect(wrong({ failures: [{ question: 'q', expected: ['noPropose (no propose_* call)'], got: ['propose_pipeline'] }] })).toBe(false);
    expect(wrong({ perTool: { list_pipelines: { cases: 1, passed: 2, accuracy: 1 } } })).toBe(false);
    expect(wrong({ perTool: { list_pipelines: { cases: 2, passed: 1, accuracy: 1 } } })).toBe(false);
  });
});

describe('the tools a live call sends', () => {
  it('are what a real turn sends, less execute: one step never runs a tool', () => {
    const execute = async (): Promise<string> => 'ran';
    const sent = modelVisibleTools({ a: { description: 'd', inputSchema: 's', execute, providerOptions: { x: 1 }, strict: true } } as never);
    expect(sent).toEqual({ a: { description: 'd', inputSchema: 's', providerOptions: { x: 1 }, strict: true } });
  });

  it('is every tool the real builder offers the caller', () => {
    const deps = evalDeps(profileFor(ASK_TOOL_EVAL_CASES[0]!.caller));
    expect(Object.keys(modelVisibleTools(buildAgentTools(deps)))).toEqual(Object.keys(buildAgentTools(deps)));
  });
});

describe('the live runner preflight', () => {
  const platform = { provider: 'platform-bedrock', modelId: 'm', keySource: 'platform' };

  it('refuses with the setup message when the Platform model is off, without resolving a model', () => {
    const resolve = jest.fn(() => platform);
    expect(() => requirePlatformModel(false, resolve)).toThrow(new EvalSetupError(NO_PLATFORM_MODEL));
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses when the Platform model cannot be resolved, naming why', () => {
    expect(() => requirePlatformModel(true, () => { throw new Error('not configured (AWS_REGION)'); })).toThrow(/could not be resolved: not configured \(AWS_REGION\)/);
  });

  it('refuses a model that is not the Platform model', () => {
    expect(() => requirePlatformModel(true, () => ({ ...platform, provider: 'anthropic', keySource: 'request' }))).toThrow(/is not the Platform model/);
  });

  it('returns the Platform model', () => {
    expect(requirePlatformModel(true, () => platform)).toBe(platform);
  });

  it('refuses a fixture that does not record the current prompt', () => {
    expect(() => requireCurrentFixture({ version: 'ask-agent@8', fingerprint: 'a' }, 'ask-agent@9', 'a')).toThrow(EvalSetupError);
    expect(() => requireCurrentFixture({ version: 'ask-agent@9', fingerprint: 'a' }, 'ask-agent@9', 'b')).toThrow(/regenerate with UPDATE_PROMPT_FINGERPRINT=1/);
    expect(() => requireCurrentFixture({ version: 'ask-agent@9', fingerprint: 'a' }, 'ask-agent@9', 'a')).not.toThrow();
  });

  it('fingerprints the same tool surface as the CI pin', () => {
    const harness = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({})), EVERY_GRANT) as never) as unknown as Record<string, unknown>;
    const live = buildAgentTools(evalDeps(EVERY_GRANT)) as unknown as Record<string, unknown>;
    const sources = { system: AGENT_SYSTEM, callerProfileBlock, unmetRequirement };
    expect(promptFingerprint({ ...sources, tools: live })).toBe(promptFingerprint({ ...sources, tools: harness }));
    expect(FINGERPRINT_FIXTURE.pathname.endsWith('/test/fixtures/agent-prompt-fingerprint.json')).toBe(true);
  });
});
