// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The agent prompt fingerprint: a sha256 over everything the model sees before
 * the conversation. ONE computation, shared by the CI pin
 * (test/prompt-fingerprint.test.ts) and the live tool-choice eval
 * (test/tool-eval-live.ts), so the fingerprint a live result records is the one
 * the pin compares.
 *
 * It imports nothing from jest: the live eval runs it as a plain script. The
 * caller hands in the modules it loaded (the suite loads them after its mocks).
 */

import { createHash } from 'node:crypto';
import { ALL_FEATURE_FLAGS, ALL_PERMISSIONS, ASK_PAGE_CONTEXTS } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { unmetRequirement as UnmetRequirement } from '../../src/services/agent-tools.js';
import type { callerProfileBlock as CallerProfileBlock } from '../../src/services/caller-profile.js';
import type { CallerProfile, ToolMeta } from '../../src/services/tool-deps.js';

/** The committed fixture the pin and the live eval share. */
export const FINGERPRINT_FIXTURE = new URL('../fixtures/agent-prompt-fingerprint.json', import.meta.url);

/** A caller who is OFFERED every tool by holding every permission and feature (not by being superadmin). */
export const EVERY_GRANT: CallerProfile = {
  role: 'owner',
  tier: 'enterprise',
  isSuperAdmin: false,
  features: [...ALL_FEATURE_FLAGS],
  permissions: [...ALL_PERMISSIONS],
  servicesKnown: true,
  billingEnabled: true,
  emailEnabled: true,
};

const ENTITY_ID = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';

/** The modules the prompt's wording comes from, handed in by the caller (the suite loads them after its mocks). */
export interface PromptSources {
  /** The static instructions (agent-prompt `AGENT_SYSTEM`). */
  system: string;
  /** caller-profile `callerProfileBlock` (which renders `pageContextLine`). */
  callerProfileBlock: typeof CallerProfileBlock;
  /** agent-tools `unmetRequirement`: the "needs ..." wording of a tool the caller is not offered. */
  unmetRequirement: typeof UnmetRequirement;
  /** The built tools offered {@link EVERY_GRANT}. */
  tools: Readonly<Record<string, unknown>>;
}

/**
 * The caller-profile block for fixed profiles: every branch of its wording
 * (parent org or not, features and permissions or none, superadmin, billing
 * on / off / unknown, hidden tools) and every page's context line, with and
 * without an entity. The hidden-tools line carries what `unmetRequirement`
 * says for each kind of requirement (a permission, a plan feature, an instance
 * service), so its wording is pinned too. The inputs are literals, so only
 * WORDING moves the hash (a new feature flag, permission or tool requirement
 * does not).
 */
function profileBlocks(src: Pick<PromptSources, 'callerProfileBlock' | 'unmetRequirement'>): string[] {
  const block = src.callerProfileBlock;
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
  const needs = (requires: NonNullable<ToolMeta['requires']>): string => {
    const said = src.unmetRequirement({ requires, scope: 'own-org' }, bare);
    if (said === undefined) throw new Error(`unmetRequirement says nothing for ${JSON.stringify(requires)} on a caller with no grants and billing off`);
    return said;
  };
  const hidden = [
    { name: 'recent_changes', needs: needs({ permission: 'audit:read' }) },
    { name: 'propose_report', needs: needs({ feature: 'stakeholder_reports' }) },
    { name: 'usage_spend', needs: needs({ service: 'billing' }) },
  ];
  return [
    block(member, { hidden }),
    block(bare),
    block(superadmin),
    ...ASK_PAGE_CONTEXTS.flatMap((page) => [
      block(member, { context: { page } }),
      block(member, { context: { page, entityId: ENTITY_ID } }),
    ]),
  ];
}

/** A built tool as the fingerprint reads it. */
interface DescribedTool { description?: string; inputSchema: unknown }

/** Every tool in `tools`: [name, description, JSON-schema input], sorted by name. */
export function toolSurface(tools: Readonly<Record<string, unknown>>): Array<[string, string, unknown]> {
  return Object.entries(tools)
    .map(([name, entry]): [string, string, unknown] => {
      const t = entry as DescribedTool;
      return [name, t.description ?? '', z.toJSONSchema(t.inputSchema as z.ZodType, { io: 'input', unrepresentable: 'any' })];
    })
    .sort(([a], [b]) => a.localeCompare(b));
}

/**
 * The fingerprint: sha256 over the static system prompt, the fixed profile
 * blocks and the tool surface offered {@link EVERY_GRANT}.
 */
export function promptFingerprint(src: PromptSources): string {
  return createHash('sha256')
    .update(JSON.stringify({ system: src.system, profiles: profileBlocks(src), tools: toolSurface(src.tools) }))
    .digest('hex');
}
