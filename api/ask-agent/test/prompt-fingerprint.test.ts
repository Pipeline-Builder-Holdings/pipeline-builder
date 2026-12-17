// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AGENT_PROMPT_VERSION is recorded on every `ask.agent.turn` audit row, so it
 * must move whenever what the model is told moves. This pins it to a sha256
 * over everything the model sees before the conversation:
 *
 *  - the static instructions (`AGENT_SYSTEM`);
 *  - the caller-profile block, rendered for fixed profiles that reach every
 *    branch of its wording and every page's context line;
 *  - every tool's name, description and JSON-schema input, from the REAL tool
 *    builder for a caller holding every permission and feature (so every tool
 *    is offered), sorted by name.
 *
 * The committed fixture test/fixtures/agent-prompt-fingerprint.json holds
 * `{ version, fingerprint }`. Any wording, description or schema change fails
 * here until AGENT_PROMPT_VERSION is bumped AND the fixture is regenerated:
 *
 *   UPDATE_PROMPT_FINGERPRINT=1 npx jest test/prompt-fingerprint.test.ts
 *
 * Regenerating refuses a changed fingerprint under an unbumped version, so the
 * regeneration cannot stand in for the bump. Keys of the fixture other than
 * `version` and `fingerprint` (the live-eval result, `liveEval`) are kept on
 * regeneration. The computation itself lives in helpers/prompt-fingerprint.ts,
 * shared with the live eval (test/tool-eval-live.ts).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jest, describe, it, expect } from '@jest/globals';
import { ASK_TOOLS } from '@pipeline-builder/api-core';

import { EVERY_GRANT, FINGERPRINT_FIXTURE, promptFingerprint, toolSurface } from './helpers/prompt-fingerprint.js';
import { liveEvalSchema } from './helpers/tool-eval.js';
import { aiCoreWithIdentityTool, harnessDeps, recordingClients } from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { buildAgentTools, unmetRequirement } = await import('../src/services/agent-tools.js');
const { AGENT_PROMPT_VERSION, AGENT_SYSTEM } = await import('../src/services/agent-prompt.js');
const { callerProfileBlock } = await import('../src/services/caller-profile.js');

const FIXTURE = fileURLToPath(FINGERPRINT_FIXTURE);
const REGENERATE = 'UPDATE_PROMPT_FINGERPRINT=1 npx jest test/prompt-fingerprint.test.ts';

/**
 * The committed record. `version` and `fingerprint` are checked here; a
 * `liveEval` result (written by the live tool-choice eval, `eval-live`) rides
 * along and is checked for its shape only: its accuracy and whether it ran
 * against the current fingerprint are not CI's to judge (CI has no Platform
 * model to refresh it with).
 */
interface FingerprintFixture {
  version: string;
  fingerprint: string;
  [extra: string]: unknown;
}

/** Every tool the real builder offers EVERY_GRANT (see helpers/prompt-fingerprint). */
const builtTools = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({})), EVERY_GRANT) as never) as unknown as Record<string, unknown>;
const tools = toolSurface(builtTools);
const fingerprint = promptFingerprint({ system: AGENT_SYSTEM, callerProfileBlock, unmetRequirement, tools: builtTools });

/** The integer after `ask-agent@`. */
const versionNumber = (v: string): number => Number(/^ask-agent@(\d+)$/.exec(v)?.[1] ?? NaN);

function readFixture(): FingerprintFixture | undefined {
  try {
    return JSON.parse(readFileSync(FIXTURE, 'utf8')) as FingerprintFixture;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}
const committed = readFixture();

if (process.env.UPDATE_PROMPT_FINGERPRINT === '1') {
  if (committed && committed.fingerprint !== fingerprint && versionNumber(AGENT_PROMPT_VERSION) <= versionNumber(committed.version)) {
    throw new Error(`The prompt changed but AGENT_PROMPT_VERSION is still ${AGENT_PROMPT_VERSION} (the fixture records ${committed.version}): bump it in src/services/agent-prompt.ts first, then regenerate.`);
  }
  writeFileSync(FIXTURE, `${JSON.stringify({ ...committed, version: AGENT_PROMPT_VERSION, fingerprint }, null, 2)}\n`);
}

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as FingerprintFixture;

describe('the agent prompt fingerprint', () => {
  it('covers every tool in api-core ASK_TOOLS', () => {
    expect(tools.map(([name]) => name)).toEqual(Object.keys(ASK_TOOLS).sort((a, b) => a.localeCompare(b)));
    expect(tools).toHaveLength(Object.keys(ASK_TOOLS).length);
  });

  it('the version is ask-agent@<n>', () => {
    expect(AGENT_PROMPT_VERSION).toMatch(/^ask-agent@\d+$/);
  });

  it('matches the committed fixture: a prompt, profile or tool change needs a version bump and a regenerated fixture', () => {
    if (fixture.version === AGENT_PROMPT_VERSION && fixture.fingerprint !== fingerprint) {
      throw new Error(`What the model is told changed (system prompt, caller-profile block, or a tool's name, description or input schema) but AGENT_PROMPT_VERSION is still ${AGENT_PROMPT_VERSION}. Bump it in src/services/agent-prompt.ts, then run: ${REGENERATE}`);
    }
    if (fixture.version !== AGENT_PROMPT_VERSION) {
      throw new Error(`AGENT_PROMPT_VERSION is ${AGENT_PROMPT_VERSION} but the fixture records ${fixture.version}: regenerate it with: ${REGENERATE}`);
    }
    expect({ version: fixture.version, fingerprint: fixture.fingerprint }).toEqual({ version: AGENT_PROMPT_VERSION, fingerprint });
  });

  it('a recorded live-eval result has the live runner\'s shape (its accuracy and freshness are not checked here)', () => {
    const parsed = fixture.liveEval === undefined ? { success: true as const } : liveEvalSchema.safeParse(fixture.liveEval);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });
});
