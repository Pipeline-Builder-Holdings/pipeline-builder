// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// Tool set for the "Ask" agent's tool-calling loop. All tools are READ or
// PROPOSE — none of them writes. A propose tool either calls a service's
// `/generate` endpoint (forwarding the user's token) or drafts in process, and
// returns a DRAFT; the actual create/update/request is a separate, explicit user
// action in the UI (confirm gate), committed through the user's own session.
// So the agent can never mutate anything.
//
// That holds for the remediation tools too, even though they target endpoints
// the platform already treats as "requests": filing a change request or an
// exemption request IS a write (a stored pending row, an audit event and a
// notification to approvers), and the approval is a SEPARATE endpoint decided by
// a different capability. See `tools/remediation.ts` for the full reasoning.
//
// Every tool acts as the CALLING USER via their forwarded bearer token, so each
// owning service re-checks permissions, tenancy, compliance and quota exactly as
// it would for that user's own request. `orgId` is injected from the
// authenticated caller and is never a model input.

import type { ToolSet } from '@pipeline-builder/ai-core';
import {
  aiErrorCode, ASK_PROPOSAL_PERMISSION, askTool, hasPermission, isValidPermission, orgSettingSpec, readReportEditState, reportEditPermissions,
  type AskProposalKind, type Permission,
} from '@pipeline-builder/api-core';

import { redactForModel } from './secret-redaction.js';
import type { AgentToolDeps, CallerProfile, HiddenTool, ToolMeta, ToolService } from './tool-deps.js';
import { accessToolMeta, accessTools } from './tools/access.js';
import { alertToolMeta, alertTools } from './tools/alerts.js';
import { complianceToolMeta, complianceTools } from './tools/compliance.js';
import { createToolMeta, createTools } from './tools/create.js';
import { deployToolMeta, deployTools } from './tools/deploy.js';
import { diagnoseToolMeta, diagnoseTools } from './tools/diagnose.js';
import { editToolMeta, editTools } from './tools/edits.js';
import { knowledgeToolMeta, knowledgeTools } from './tools/knowledge.js';
import { orgSettingsToolMeta, orgSettingsTools } from './tools/org-settings.js';
import { platformReadToolMeta, platformReadTools } from './tools/platform-reads.js';
import { pluginToolMeta, pluginTools } from './tools/plugins.js';
import { remediationToolMeta, remediationTools } from './tools/remediation.js';
import { reportToolMeta, reportTools } from './tools/reports.js';
import { securityToolMeta, securityTools } from './tools/security.js';

export type { AgentToolDeps } from './tool-deps.js';

/**
 * The permissions a drafted proposal needs to COMMIT, from the shared table.
 *
 * `org-settings-edit` has no single answer — its requirement is the union over
 * the allowlist rows it actually touches — so it is derived from the draft's own
 * `changedFields`, the same way the dashboard derives it.
 *
 * A draft's own `commit.permission` is ADDED to the kind's entry, never put in
 * its place — the dashboard's rule — so a draft can only be stricter: a rollup
 * report needs `reports:rollup` on top of `reports:write`.
 *
 * `report-edit` can need two more than its entry (a rollup scope and new
 * recipients on an auto-sending report), which one `commit.permission` cannot
 * say, so it is read off the draft's own sides with api-core's
 * `reportEditPermissions`, as the dashboard does.
 */
export function commitPermissions(output: Record<string, unknown>): Permission[] {
  const kind = output.kind as AskProposalKind | undefined;
  if (!kind || !Object.hasOwn(ASK_PROPOSAL_PERMISSION, kind)) return [];
  const base = ASK_PROPOSAL_PERMISSION[kind];
  if (base) {
    const own = (output.commit as { permission?: unknown } | undefined)?.permission;
    const needed = new Set<Permission>(kind === 'report-edit' ? reportEditNeeds(output) : [base]);
    needed.add(base);
    if (typeof own === 'string' && isValidPermission(own)) needed.add(own);
    return [...needed];
  }
  if (kind !== 'org-settings-edit') return [];
  const fields = Array.isArray(output.changedFields) ? output.changedFields : [];
  const out = new Set<Permission>();
  for (const f of fields) {
    const spec = typeof f === 'string' ? orgSettingSpec(f) : undefined;
    if (spec) out.add(spec.permission);
  }
  return [...out];
}

/** What applying a report edit needs, from its two sides; just `reports:write` when they cannot be read. */
function reportEditNeeds(output: Record<string, unknown>): Permission[] {
  const current = readReportEditState(output.current);
  const proposed = readReportEditState(output.proposed);
  const changed = Array.isArray(output.changedFields) ? output.changedFields.filter((f): f is string => typeof f === 'string') : [];
  return current && proposed ? reportEditPermissions(current, proposed, changed) : ['reports:write'];
}

/**
 * Tell each draft whether the CALLER can apply it.
 *
 * Wrapped once here rather than added to twelve return shapes, so a propose tool
 * added later carries it without anyone remembering to. It rides the TOOL RESULT
 * on purpose: that is what re-enters the model's context, which is what lets the
 * agent finish the thought — "drafted; applying needs `pipelines:write`, which
 * you don't have" — instead of handing back a draft that dead-ends at a
 * greyed-out button.
 *
 * ADVISORY ONLY. Nothing here refuses, and the tools still draft what the caller
 * cannot apply, because a draft they pass to an admin is the point of drafting.
 * Enforcement is unchanged: the commit goes through the user's own session to
 * the owning service, which re-checks.
 */
function withAppliability(tools: ToolSet, holds: (p: Permission) => boolean): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    const execute = (t as { execute?: (...a: unknown[]) => Promise<unknown> }).execute;
    if (askTool(name)?.role !== 'propose' || typeof execute !== 'function') {
      out[name] = t;
      continue;
    }
    out[name] = {
      ...t,
      execute: async (...args: unknown[]) => {
        const result = await execute(...args);
        if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
        const needed = commitPermissions(result as Record<string, unknown>);
        if (needed.length === 0) return result;
        const missing = needed.filter((perm) => !holds(perm));
        return { ...result, appliable: { ok: missing.length === 0, requires: needed, missing } };
      },
    } as ToolSet[string];
  }
  return out;
}

/**
 * The most characters of one tool result the MODEL reads. The result re-enters
 * the context on every later step of the turn, so without a cap one `aiCalls`
 * unit could carry millions of input tokens (a large pipeline inspected, then
 * four more steps) — or overflow the context and fail the turn.
 */
export const MODEL_RESULT_MAX_CHARS = 32_000;

/**
 * What the MODEL sees of every tool result: the result with each secret value
 * replaced by a `[REDACTED:<tag>]` placeholder (`redactForModel`), cut to
 * {@link MODEL_RESULT_MAX_CHARS} with a marker that says how big it was and to
 * narrow the query.
 *
 * Wrapped once here, for every tool, rather than remembered per tool: an
 * `inspect_pipeline` returns the whole pipeline — env values, a source token —
 * and so do a template read and a drafted edit's before/after. The stream part
 * the Ask panel renders is the UNREDACTED, uncut result (`toModelOutput`
 * changes only the model's copy), so a reviewable diff still shows real values,
 * and the edit tools restore the real values behind any placeholder the model
 * hands back.
 */
function withModelRedaction(tools: ToolSet): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    out[name] = {
      ...t,
      toModelOutput: ({ output }: { output: unknown }) => {
        const redacted = redactForModel(output);
        const text = typeof redacted === 'string' ? redacted : (JSON.stringify(redacted ?? null) ?? 'null');
        if (text.length > MODEL_RESULT_MAX_CHARS) {
          return {
            type: 'text' as const,
            value: `${text.slice(0, MODEL_RESULT_MAX_CHARS)}\n[TRUNCATED: this result was ${text.length} characters and only the first ${MODEL_RESULT_MAX_CHARS} are shown. `
              + 'Do not guess at the rest: narrow the query (one pipeline, a shorter window, a filter) and call the tool again.]',
          };
        }
        return typeof redacted === 'string'
          ? { type: 'text' as const, value: redacted }
          : { type: 'json' as const, value: JSON.parse(text) };
      },
    } as ToolSet[string];
  }
  return out;
}

/**
 * A tool's failure as the MODEL reads it. When a tool's `execute` throws, the AI
 * SDK hands the error's MESSAGE to the model on the next step — and a provider's
 * error (an in-process draft's) can carry account and request ids or an echo of
 * the prompt, which the model could repeat. So every tool fails with one fixed
 * sentence and the bounded code (api-core `aiErrorCode`), the original kept as
 * `cause` for the route's tool-error telemetry.
 *
 * The turn's OWN end (its abort signal fired, an abort or timeout error) passes
 * through unchanged: the route reads it as the turn ending, and it carries no
 * provider text.
 */
function withSafeFailures(tools: ToolSet, signal: AbortSignal | undefined): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    const execute = (t as { execute?: (...a: unknown[]) => Promise<unknown> }).execute;
    if (typeof execute !== 'function') {
      out[name] = t;
      continue;
    }
    out[name] = {
      ...t,
      execute: async (...args: unknown[]) => {
        try {
          return await execute(...args);
        } catch (err) {
          const ended = signal?.aborted || (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));
          if (ended) throw err;
          throw new Error(`${name} failed (${aiErrorCode(err)}). Tell the user this step failed; do not repeat it in this reply.`, { cause: err });
        }
      },
    } as ToolSet[string];
  }
  return out;
}

/**
 * Every tool module: its declarations (rule R5) beside the builder of its
 * tools — ONE list, so a module is added in one place and its tools can never
 * be built without their declarations (or the other way round).
 */
const TOOL_MODULES: ReadonlyArray<{ meta: Readonly<Record<string, ToolMeta>>; build: (deps: AgentToolDeps) => ToolSet }> = [
  // Docs, platform capabilities and error codes.
  { meta: knowledgeToolMeta, build: knowledgeTools },
  // Diagnosis + catalog reads.
  { meta: diagnoseToolMeta, build: diagnoseTools },
  // Policy awareness.
  { meta: complianceToolMeta, build: complianceTools },
  // Create proposals (each compliance-checked; templates additionally validated).
  { meta: createToolMeta, build: createTools },
  // Edit proposals.
  { meta: editToolMeta, build: editTools },
  // Remediation into the org's existing approval queues.
  { meta: remediationToolMeta, build: remediationTools },
  // Org settings, behind the shared allowlist.
  { meta: orgSettingsToolMeta, build: orgSettingsTools },
  // Stakeholder reports: draft a new one (create-only), and find one and its runs.
  { meta: reportToolMeta, build: reportTools },
  // The org's rules, requests, toolchain, recent changes, usage and spend.
  { meta: platformReadToolMeta, build: platformReadTools },
  // Plugins, their versions and the steps that run them.
  { meta: pluginToolMeta, build: pluginTools },
  // A pipeline's security and deploys; the org's alerts and Roles.
  { meta: securityToolMeta, build: securityTools },
  { meta: deployToolMeta, build: deployTools },
  { meta: alertToolMeta, build: alertTools },
  { meta: accessToolMeta, build: accessTools },
];

/** Merge per-module records into one, refusing a name two modules both claim (a spread would silently keep the last). */
function mergeByName<T>(parts: ReadonlyArray<Readonly<Record<string, T>>>, what: string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const part of parts) {
    for (const [name, value] of Object.entries(part)) {
      if (Object.hasOwn(out, name)) throw new Error(`Ask tool ${name} is declared by two modules (${what})`);
      out[name] = value;
    }
  }
  return out;
}

/**
 * Every tool's declaration (rule R5), by tool name — one entry per tool
 * {@link buildAgentTools} can return and per api-core ASK_TOOLS entry (the
 * conformance suite holds the three equal).
 */
export const TOOL_META: Readonly<Record<string, ToolMeta>> = mergeByName(TOOL_MODULES.map((m) => m.meta), 'TOOL_META');

/**
 * The FIRST requirement of a tool this caller does not meet this turn (rule
 * R5), in the order: permission (a superadmin holds every one), plan feature (a
 * superadmin has every one), then the instance's optional service (nobody is
 * exempt from that: the service is not there). Undefined when the tool is
 * usable — the tool is then OFFERED. Offering only, never an access check:
 * every read still rides the caller's token. Worded for the caller profile
 * (`permission audit:read`).
 */
export function unmetRequirement(meta: ToolMeta, profile: CallerProfile): string | undefined {
  const req = meta.requires;
  if (!req) return undefined;
  if (req.permission && !hasPermission(profile.permissions, req.permission, profile.isSuperAdmin)) return `permission ${req.permission}`;
  if (req.feature && !profile.isSuperAdmin && !profile.features.includes(req.feature)) return `plan feature ${req.feature}`;
  if (req.service && profile[SERVICE_SWITCH[req.service]] !== true) return `the ${req.service} service, which is off on this instance`;
  return undefined;
}

/** The caller-profile switch that says the instance runs each optional service. */
const SERVICE_SWITCH = {
  billing: 'billingEnabled',
} as const satisfies Record<ToolService, keyof CallerProfile>;

/**
 * The tools NOT offered to this caller this turn, sorted, each with the first
 * requirement it misses — told to the model in the caller profile so Ask can
 * name what is missing (`recent_changes (needs permission audit:read)`)
 * instead of pretending the capability does not exist.
 */
export function hiddenTools(deps: Pick<AgentToolDeps, 'profile'>): HiddenTool[] {
  return Object.entries(TOOL_META)
    .flatMap(([name, meta]) => {
      const needs = unmetRequirement(meta, deps.profile);
      return needs === undefined ? [] : [{ name, needs }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every tool, before offering. */
function allTools(deps: AgentToolDeps): ToolSet {
  return mergeByName(TOOL_MODULES.map((m) => m.build(deps)), 'tools');
}

/**
 * Only the tools this caller meets every requirement of ({@link unmetRequirement}). A tool without a
 * declaration is a build error, never offered or hidden by default: every
 * suite that builds the tools fails on it.
 */
function offered(tools: ToolSet, profile: CallerProfile): ToolSet {
  return Object.fromEntries(Object.entries(tools).filter(([name]) => {
    const meta = Object.hasOwn(TOOL_META, name) ? TOOL_META[name] : undefined;
    if (!meta || !askTool(name)) throw new Error(`Ask tool ${name} has no TOOL_META or api-core ASK_TOOLS entry`);
    return unmetRequirement(meta, profile) === undefined;
  }));
}

/**
 * Build the agent's tools: every tool this caller can USE this turn (rule R5).
 * Every tool acts as the calling user (token-forwarded).
 */
export function buildAgentTools(deps: AgentToolDeps): ToolSet {
  return withModelRedaction(withSafeFailures(withAppliability(offered(allTools(deps), deps.profile), deps.holdsPermission), deps.abortSignal));
}
