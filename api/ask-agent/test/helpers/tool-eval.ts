// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The tool-choice eval's shared parts: the case shape, the caller a case
 * describes, how one model answer is scored, the recorded live result and how
 * it is written into the prompt-fingerprint fixture.
 *
 * Used by the CI check (test/ask-tool-eval.test.ts) and by the live runner
 * (test/tool-eval-live.ts, the `eval-live` task). It imports nothing from jest:
 * the live runner is a plain script. The model is always INJECTED
 * (`firstToolCall`), so the scoring and the fixture writing are tested without one.
 */

import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ToolSet } from '@pipeline-builder/ai-core';
import { askTool, isAskToolName, type AskPageContext, type AskPageContextBody, type AskToolName, type FeatureFlag, type OrgRole, type Permission } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, CallerProfile } from '../../src/services/tool-deps.js';

/** Who asks: what the verified session would carry. */
export interface EvalCaller {
  /** The caller's role in the organization (default: member). */
  readonly role?: OrgRole;
  readonly permissions: readonly Permission[];
  readonly features: readonly FeatureFlag[];
  /** The instance runs the billing service (default: on). */
  readonly billing?: boolean;
}

/**
 * What a right answer does with its FIRST tool call:
 *  - `tools`: calls one of these (each must be offered to the caller);
 *  - `noPropose`: calls no `propose_*` tool (an offered read, a docs lookup or no tool at all are all fine).
 */
export type EvalExpect =
  | { readonly tools: readonly [AskToolName, ...AskToolName[]] }
  | { readonly noPropose: true };

/** One tool-choice case. */
export interface ToolEvalCase {
  readonly question: string;
  /** The console page the question is asked from. */
  readonly page?: AskPageContext;
  /** The entity that page shows (a UUID). Only with `page`. */
  readonly entityId?: string;
  readonly caller: EvalCaller;
  readonly expect: EvalExpect;
  /** Tools this caller must NOT be offered (each must be in the caller profile's hidden list). */
  readonly hidden?: readonly AskToolName[];
}

/** The per-tool key a `noPropose` case is counted under. */
export const NO_PROPOSE = 'noPropose';

/** The caller profile a case describes: a member of a pro org, every optional service on unless said. */
export function profileFor(caller: EvalCaller): CallerProfile {
  return {
    role: caller.role ?? 'member',
    tier: 'pro',
    features: [...caller.features],
    permissions: [...caller.permissions],
    isSuperAdmin: false,
    servicesKnown: true,
    billingEnabled: caller.billing ?? true,
    emailEnabled: true,
  };
}

/** The page context a case is asked with, if any. */
export function contextFor(c: ToolEvalCase): AskPageContextBody | undefined {
  if (!c.page) return undefined;
  return c.entityId ? { page: c.page, entityId: c.entityId } : { page: c.page };
}

/** How a first call to a tool the caller was NOT offered is recorded (it is never right). */
export const notOffered = (name: string): string => `not offered: ${name}`;

/**
 * The first tool call of a model step, or null for none. A call naming a tool
 * that was not offered (the model invented it, or named one the caller is
 * not offered) is recorded with {@link notOffered}, so it is never scored right.
 */
export function firstCallOf(toolCalls: ReadonlyArray<{ toolName: string }> | undefined, offered: Readonly<Record<string, unknown>>): string | null {
  const name = toolCalls?.[0]?.toolName;
  if (name === undefined) return null;
  return Object.hasOwn(offered, name) ? name : notOffered(name);
}

/** The tools a live call sends: what a real turn sends, less `execute` (one step never runs a tool). */
export function modelVisibleTools(tools: ToolSet): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, t]) => {
    const { execute: _execute, ...visible } = t as Record<string, unknown>;
    return [name, visible];
  })) as ToolSet;
}

/** Whether `name` is a propose tool in the catalog. */
export const isProposeTool = (name: string): boolean => askTool(name)?.role === 'propose';

/**
 * Whether a first tool call (`null`: the model called none) is right for the
 * case. A call to anything but an offered catalog tool ({@link firstCallOf})
 * is wrong for every case.
 */
export function scoreFirstCall(c: ToolEvalCase, called: string | null): boolean {
  if ('tools' in c.expect) return called !== null && (c.expect.tools as readonly string[]).includes(called);
  return called === null || (isAskToolName(called) && !isProposeTool(called));
}

/** The per-tool keys a case counts toward: its expected tools, or {@link NO_PROPOSE}. */
export function caseKeys(c: ToolEvalCase): string[] {
  return 'tools' in c.expect ? [...c.expect.tools] : [NO_PROPOSE];
}

/** The tools a case names as right (for a report line). */
const expectedOf = (c: ToolEvalCase): string[] => ('tools' in c.expect ? [...c.expect.tools] : [`${NO_PROPOSE} (no propose_* call)`]);

const tally = z.object({ cases: z.number().int().min(0), passed: z.number().int().min(0), accuracy: z.number().min(0).max(1) }).strict();

const ratio = (passed: number, cases: number): number => (cases === 0 ? 0 : Math.round((passed / cases) * 10_000) / 10_000);

/**
 * The live result recorded beside the fingerprint (`liveEval`). Accuracy counts
 * a case as passed only when EVERY run's first tool call was right. The numbers
 * must add up, so a hand-edited result does not pass for a measured one.
 */
export const liveEvalSchema = z.object({
  version: z.string().regex(/^ask-agent@\d+$/),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  model: z.object({ provider: z.string().min(1), modelId: z.string().min(1) }).strict(),
  runAt: z.iso.datetime(),
  runsPerCase: z.number().int().min(1),
  cases: z.number().int().min(1),
  passed: z.number().int().min(0),
  accuracy: z.number().min(0).max(1),
  perTool: z.record(z.string().min(1), tally),
  failures: z.array(z.object({ question: z.string(), expected: z.array(z.string()), got: z.array(z.string().nullable()) }).strict()),
}).strict().superRefine((r, ctx) => {
  const wrong = (message: string, path: PropertyKey[]): void => ctx.addIssue({ code: 'custom', message, path });
  if (r.passed > r.cases) wrong(`passed (${r.passed}) exceeds cases (${r.cases})`, ['passed']);
  if (r.accuracy !== ratio(r.passed, r.cases)) wrong(`accuracy is not passed / cases (${ratio(r.passed, r.cases)})`, ['accuracy']);
  if (r.failures.length !== r.cases - r.passed) wrong(`${r.failures.length} failures listed for ${r.cases - r.passed} failed cases`, ['failures']);
  r.failures.forEach((f, i) => {
    if (f.got.length !== r.runsPerCase) wrong(`${f.got.length} runs recorded, not ${r.runsPerCase}`, ['failures', i, 'got']);
  });
  for (const [key, t] of Object.entries(r.perTool)) {
    if (t.passed > t.cases) wrong(`passed (${t.passed}) exceeds cases (${t.cases})`, ['perTool', key, 'passed']);
    if (t.accuracy !== ratio(t.passed, t.cases)) wrong(`accuracy is not passed / cases (${ratio(t.passed, t.cases)})`, ['perTool', key, 'accuracy']);
  }
});
export type LiveEval = z.infer<typeof liveEvalSchema>;

/** What {@link runLiveEval} measures; the runner adds who and what it ran against. */
export type LiveEvalScore = Pick<LiveEval, 'runsPerCase' | 'cases' | 'passed' | 'accuracy' | 'perTool' | 'failures'>;

/** The first tool the model called for one run of one case, or null for none. */
export type FirstToolCall = (c: ToolEvalCase, run: number) => Promise<string | null>;

/**
 * Run every case `runs` times through `firstToolCall`, `concurrency` calls at a
 * time, and score it. A failed call rejects the whole run, and no further call
 * starts: a model, credential, rate-limit or timeout error is never scored as a
 * wrong answer, and a run that cannot be recorded spends nothing more.
 */
export async function runLiveEval(opts: {
  cases: readonly ToolEvalCase[];
  runs: number;
  firstToolCall: FirstToolCall;
  concurrency?: number;
  onCase?: (c: ToolEvalCase, got: ReadonlyArray<string | null>, passed: boolean) => void;
}): Promise<LiveEvalScore> {
  const { cases, runs, firstToolCall } = opts;
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`runs must be a positive integer, got ${runs}`);
  const jobs = cases.flatMap((c, i) => Array.from({ length: runs }, (_, run) => ({ i, c, run })));
  const got: Array<Array<string | null>> = cases.map(() => Array.from({ length: runs }, () => null));
  const remaining = cases.map(() => runs);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < jobs.length) {
      const job = jobs[next++]!;
      try {
        got[job.i]![job.run] = await firstToolCall(job.c, job.run);
      } catch (err) {
        failed = true;
        throw err;
      }
      if (--remaining[job.i]! === 0) opts.onCase?.(job.c, got[job.i]!, got[job.i]!.every((g) => scoreFirstCall(job.c, g)));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 1, jobs.length)) }, worker));

  const perTool: Record<string, { cases: number; passed: number; accuracy: number }> = {};
  const failures: LiveEval['failures'] = [];
  let passed = 0;
  cases.forEach((c, i) => {
    const ok = got[i]!.every((g) => scoreFirstCall(c, g));
    if (ok) passed++;
    else failures.push({ question: c.question, expected: expectedOf(c), got: got[i]! });
    for (const key of caseKeys(c)) {
      const t = (perTool[key] ??= { cases: 0, passed: 0, accuracy: 0 });
      t.cases++;
      if (ok) t.passed++;
    }
  });
  for (const t of Object.values(perTool)) t.accuracy = ratio(t.passed, t.cases);
  const sortedPerTool = Object.fromEntries(Object.entries(perTool).sort(([a], [b]) => a.localeCompare(b)));
  return { runsPerCase: runs, cases: cases.length, passed, accuracy: ratio(passed, cases.length), perTool: sortedPerTool, failures };
}

/**
 * Record `liveEval` in the fingerprint fixture, keeping every other key
 * (`version`, `fingerprint`) as it is. The result is validated first, and must
 * name the version and fingerprint the fixture records (a fixture regenerated
 * while the run was going is not written over). The new content is staged in a
 * sibling file and renamed into place, so a failed write leaves the fixture
 * whole.
 */
export function writeLiveEval(fixture: URL | string, liveEval: LiveEval): void {
  const parsed = liveEvalSchema.parse(liveEval);
  const path = fixture instanceof URL ? fileURLToPath(fixture) : fixture;
  const current = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  requireCurrentFixture(current, parsed.version, parsed.fingerprint);
  const staged = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(staged, `${JSON.stringify({ ...current, liveEval: parsed }, null, 2)}\n`, { flag: 'wx' });
    renameSync(staged, path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(staged, { force: true });
    throw err;
  }
}

/** A reason the live eval cannot start: printed as one line, nothing written. */
export class EvalSetupError extends Error {}

/** What the live eval needs from the environment, said when it is missing. */
export const NO_PLATFORM_MODEL =
  'The live tool-choice eval runs only on the Platform model, and PLATFORM_MODEL_ENABLED is not true here. '
  + 'Set PLATFORM_MODEL_ENABLED=true, AWS_REGION (and AI_BEDROCK_PROFILES if the region has no default) and AWS credentials '
  + '(the default credential chain, or PLATFORM_MODEL_BEDROCK_PROXY_URL), then run it again. Nothing was written.';

/** The resolved model, as far as the eval reads it. */
export interface EvalModel { provider: string; modelId: string; keySource: string }

/**
 * The Platform model, or an {@link EvalSetupError}. Never an API-key provider:
 * with the Platform model off, `resolveModelSelection({})` would fall back to
 * the first provider key in the environment, so the switch is checked first.
 */
export function requirePlatformModel<M extends EvalModel>(enabled: boolean, resolve: () => M): M {
  if (!enabled) throw new EvalSetupError(NO_PLATFORM_MODEL);
  let selection: M;
  try {
    selection = resolve();
  } catch (err) {
    throw new EvalSetupError(`The Platform model could not be resolved: ${err instanceof Error ? err.message : String(err)} Nothing was written.`);
  }
  if (selection.keySource !== 'platform') {
    throw new EvalSetupError(`The resolved model ${selection.provider}/${selection.modelId} is not the Platform model (key source ${selection.keySource}). Nothing was written.`);
  }
  return selection;
}

/**
 * The fixture must already record THIS prompt: a live result is written beside
 * the fingerprint it ran against, so a stale fixture is regenerated first.
 */
export function requireCurrentFixture(fixture: { version?: unknown; fingerprint?: unknown }, version: string, fingerprint: string): void {
  if (fixture.version !== version || fixture.fingerprint !== fingerprint) {
    throw new EvalSetupError(
      `The fingerprint fixture records ${String(fixture.version)} / ${String(fixture.fingerprint)}, but the prompt is ${version} / ${fingerprint}. `
      + 'Bump AGENT_PROMPT_VERSION if the prompt changed, regenerate with UPDATE_PROMPT_FINGERPRINT=1 npx jest test/prompt-fingerprint.test.ts, then run the live eval. Nothing was written.',
    );
  }
}

/** Every catalog tool no case expects (the CI check names each one). */
export function toolsWithoutCase(cases: readonly ToolEvalCase[], catalog: readonly string[]): string[] {
  const covered = new Set<string>(cases.flatMap((c) => ('tools' in c.expect ? [...c.expect.tools] : [])));
  return catalog.filter((t) => !covered.has(t));
}

/** Every tool name a case mentions that the catalog does not have. */
export function unknownTools(c: ToolEvalCase): string[] {
  return [...('tools' in c.expect ? c.expect.tools : []), ...(c.hidden ?? [])].filter((t) => !isAskToolName(t));
}

/**
 * Tool deps for BUILDING the tools only (offering and the model-visible
 * surface). Every peer call rejects: the live eval stops at the first tool
 * call and never runs a tool, and no generation slot is ever granted.
 */
export function evalDeps(profile: CallerProfile): AgentToolDeps {
  const refuse = async (): Promise<never> => { throw new Error('The tool-choice eval never runs a tool'); };
  const client = { get: refuse, post: refuse } as unknown as AgentToolDeps['pipeline'];
  return {
    index: { size: 0, search: () => [] } as unknown as AgentToolDeps['index'],
    pipeline: client,
    plugin: client,
    platform: client,
    opsCenter: client,
    compliance: client,
    reporting: client,
    quota: client,
    billing: client,
    profile,
    emailStatus: async () => 'unknown',
    selection: () => { throw new Error('The tool-choice eval never generates in a tool'); },
    defaults: {},
    orgId: 'org-eval',
    userId: 'user-eval',
    chargeAiCall: async () => null,
    generations: { claim: () => false, delegated: () => undefined },
    maxOutputTokens: 16,
    onRefusedFields: () => undefined,
    holdsPermission: (p) => profile.permissions.includes(p),
  };
}
