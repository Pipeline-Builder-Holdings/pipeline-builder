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
 * `version` and `fingerprint` (a live-eval result recorded for the version) are
 * kept on regeneration; the checks on them belong to whoever adds them.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest, describe, it, expect } from '@jest/globals';
import { ALL_FEATURE_FLAGS, ALL_PERMISSIONS, ASK_PAGE_CONTEXTS, ASK_TOOLS } from '@pipeline-builder/api-core';
import { z } from 'zod';

import { aiCoreWithIdentityTool, FULL_PROFILE, harnessDeps, recordingClients, type ToolEntry } from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { buildAgentTools } = await import('../src/services/agent-tools.js');
const { AGENT_PROMPT_VERSION, AGENT_SYSTEM } = await import('../src/services/agent-prompt.js');
const { callerProfileBlock } = await import('../src/services/caller-profile.js');
type CallerProfile = import('../src/services/tool-deps.js').CallerProfile;

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/agent-prompt-fingerprint.json');
const REGENERATE = 'UPDATE_PROMPT_FINGERPRINT=1 npx jest test/prompt-fingerprint.test.ts';

/**
 * The committed record. `version` and `fingerprint` are checked here; any other
 * key (a live-eval result for the version, `liveEval: { fingerprint, accuracy,
 * perTool, runAt }`) rides along untouched and is checked by its own suite.
 */
interface FingerprintFixture {
  version: string;
  fingerprint: string;
  [extra: string]: unknown;
}

/** A caller who is OFFERED every tool by holding every permission and feature (not by being superadmin). */
const EVERY_GRANT: CallerProfile = {
  ...FULL_PROFILE,
  isSuperAdmin: false,
  features: [...ALL_FEATURE_FLAGS],
  permissions: [...ALL_PERMISSIONS],
};

const ENTITY_ID = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';

/**
 * The caller-profile block for fixed profiles: every branch of its wording
 * (parent org or not, features and permissions or none, superadmin, billing
 * on / off / unknown, hidden tools) and every page's context line, with and
 * without an entity. The inputs are literals, so only WORDING moves the hash
 * (a new feature flag or permission does not).
 */
function profileBlocks(): string[] {
  const member: CallerProfile = {
    role: 'member',
    tier: 'pro',
    features: ['ai_generation'],
    permissions: ['pipelines:read'],
    isSuperAdmin: false,
    parentOrgId: 'p',
    servicesKnown: true,
    billingEnabled: true,
    emailEnabled: true,
  };
  const bare: CallerProfile = {
    role: 'member',
    tier: 'developer',
    features: [],
    permissions: [],
    isSuperAdmin: false,
    servicesKnown: true,
    billingEnabled: false,
    emailEnabled: false,
  };
  const superadmin: CallerProfile = { ...bare, role: 'owner', isSuperAdmin: true, servicesKnown: false, billingEnabled: true, emailEnabled: null };
  return [
    callerProfileBlock(member, { hidden: [{ name: 'recent_changes', needs: 'permission audit:read' }, { name: 'usage_spend', needs: 'plan feature billing' }] }),
    callerProfileBlock(bare),
    callerProfileBlock(superadmin),
    ...ASK_PAGE_CONTEXTS.flatMap((page) => [
      callerProfileBlock(member, { context: { page } }),
      callerProfileBlock(member, { context: { page, entityId: ENTITY_ID } }),
    ]),
  ];
}

/** Every tool the real builder offers EVERY_GRANT: [name, description, JSON-schema input], sorted by name. */
function toolSurface(): Array<[string, string, unknown]> {
  const tools = buildAgentTools(harnessDeps(recordingClients([], () => async () => ({})), EVERY_GRANT) as never) as unknown as Record<string, ToolEntry>;
  return Object.entries(tools)
    .map(([name, entry]): [string, string, unknown] => [name, entry.description, z.toJSONSchema(entry.inputSchema, { io: 'input', unrepresentable: 'any' })])
    .sort(([a], [b]) => a.localeCompare(b));
}

const tools = toolSurface();
const fingerprint = createHash('sha256').update(JSON.stringify({ system: AGENT_SYSTEM, profiles: profileBlocks(), tools })).digest('hex');

/** The integer after `ask-agent@`. */
const versionNumber = (v: string): number => Number(/^ask-agent@(\d+)$/.exec(v)?.[1] ?? NaN);

const committed: FingerprintFixture | undefined = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) as FingerprintFixture : undefined;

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
});
