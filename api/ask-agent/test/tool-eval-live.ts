// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The LIVE tool-choice eval (the `eval-live` task). Not a jest suite and never
 * run in CI: it needs the Platform model, which CI has no credentials for.
 *
 * For each case in test/ask-tool-eval-cases.ts it sends what a real turn sends
 * (the static prompt, the case caller's profile block with the page context,
 * and the tools the real builder offers that caller) to the Platform model,
 * runs ONE step without executing any tool, and scores the first tool call.
 * Each case runs three times and passes only when all three are right. The
 * result, with the prompt version and fingerprint it ran against, is written
 * into test/fixtures/agent-prompt-fingerprint.json as `liveEval`.
 *
 * Model: only `resolveModelSelection({})` with PLATFORM_MODEL_ENABLED=true —
 * never a saved key, never an API-key provider. With no Platform model, or a
 * fixture that does not record the current prompt, it stops with one line
 * and writes nothing.
 */

import { readFileSync } from 'node:fs';
import {
  aiCallSettings, cachedSystemPrompt, generateText, platformModelEnabled, resolveModelSelection, stepCountIs, type ToolSet,
} from '@pipeline-builder/ai-core';

import { ASK_TOOL_EVAL_CASES } from './ask-tool-eval-cases.js';
import { EVERY_GRANT, FINGERPRINT_FIXTURE, promptFingerprint } from './helpers/prompt-fingerprint.js';
import {
  contextFor, evalDeps, EvalSetupError, profileFor, requireCurrentFixture, requirePlatformModel, runLiveEval, writeLiveEval, type ToolEvalCase,
} from './helpers/tool-eval.js';
import { AGENT_PROMPT_VERSION, AGENT_SYSTEM } from '../src/services/agent-prompt.js';
import { buildAgentTools, hiddenTools } from '../src/services/agent-tools.js';
import { callerProfileBlock } from '../src/services/caller-profile.js';
import { ASK_MAX_OUTPUT_TOKENS, ASK_TEMPERATURE } from '../src/services/model.js';

/** Runs per case; a case passes only when every run is right. */
const RUNS = 3;
/** Model calls in flight at once. */
const CONCURRENCY = 4;
/** One step's deadline. */
const CALL_TIMEOUT_MS = 60_000;

/** The tools as the model sees them, without `execute`: one step never runs a tool. */
function withoutExecute(tools: ToolSet): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, t]) => {
    const { description, inputSchema } = t as { description?: string; inputSchema: unknown };
    return [name, { description, inputSchema }];
  })) as ToolSet;
}

async function main(): Promise<void> {
  const selection = requirePlatformModel(platformModelEnabled(), () => resolveModelSelection({}));

  const fingerprint = promptFingerprint({ system: AGENT_SYSTEM, callerProfileBlock, tools: buildAgentTools(evalDeps(EVERY_GRANT)) });
  requireCurrentFixture(JSON.parse(readFileSync(FINGERPRINT_FIXTURE, 'utf8')) as Record<string, unknown>, AGENT_PROMPT_VERSION, fingerprint);

  const firstToolCall = async (c: ToolEvalCase): Promise<string | null> => {
    const deps = evalDeps(profileFor(c.caller));
    const context = contextFor(c);
    const profileBlock = callerProfileBlock(deps.profile, { hidden: hiddenTools(deps), ...(context ? { context } : {}) });
    const result = await generateText({
      model: selection.model,
      system: [cachedSystemPrompt(AGENT_SYSTEM), { role: 'system', content: profileBlock }],
      messages: [{ role: 'user', content: c.question }],
      tools: withoutExecute(buildAgentTools(deps)),
      stopWhen: stepCountIs(1),
      ...aiCallSettings({ selection, timeoutMs: CALL_TIMEOUT_MS, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE }),
    });
    return result.steps[0]?.toolCalls[0]?.toolName ?? null;
  };

  process.stdout.write(`eval-live: ${ASK_TOOL_EVAL_CASES.length} cases x ${RUNS} runs on ${selection.provider}/${selection.modelId} (${AGENT_PROMPT_VERSION})\n`);
  const score = await runLiveEval({
    cases: ASK_TOOL_EVAL_CASES,
    runs: RUNS,
    concurrency: CONCURRENCY,
    firstToolCall,
    onCase: (c, got, passed) => process.stdout.write(`${passed ? 'pass' : 'FAIL'}  ${c.question}  -> ${got.map((g) => g ?? '(none)').join(', ')}\n`),
  });
  writeLiveEval(FINGERPRINT_FIXTURE, {
    version: AGENT_PROMPT_VERSION,
    fingerprint,
    model: { provider: selection.provider, modelId: selection.modelId },
    runAt: new Date().toISOString(),
    ...score,
  });
  process.stdout.write(`eval-live: ${score.passed}/${score.cases} cases passed (accuracy ${score.accuracy}); recorded in test/fixtures/agent-prompt-fingerprint.json\n`);
}

try {
  await main();
} catch (err) {
  if (err instanceof EvalSetupError) {
    process.stderr.write(`eval-live: ${err.message}\n`);
  } else {
    process.stderr.write(`eval-live: a Platform model call failed, so nothing was written (check the AWS credentials and region): ${err instanceof Error ? err.message : String(err)}\n`);
  }
  process.exitCode = 1;
}
