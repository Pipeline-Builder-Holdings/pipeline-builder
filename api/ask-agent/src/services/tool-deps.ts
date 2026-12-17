// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What every agent tool is handed. Declared apart from `agent-tools.ts` so each
 * tool module can depend on the deps without depending on the composer.
 */

import type { AITokenUsage, GroundingIndex, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import type { FeatureFlag, Permission, PlanTier } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { EmailSwitch, ServiceClient } from './internal-http.js';

export interface AgentToolDeps {
  index: GroundingIndex;
  /** Pipeline service client, pre-bound to the caller's forwarded bearer token. */
  pipeline: ServiceClient;
  /** Plugin service client, pre-bound to the caller's forwarded bearer token. */
  plugin: ServiceClient;
  /** Platform service client (org settings, `/config`). */
  platform: ServiceClient;
  /** Ops-center service client (alert destinations — the `/observability` surface). */
  opsCenter: ServiceClient;
  /** Compliance service client (policy dry-runs, rules, exemptions). */
  compliance: ServiceClient;
  /** Reporting service client (execution history, DORA). */
  reporting: ServiceClient;
  /** Quota service client (the org's own headroom). */
  quota: ServiceClient;
  /** Billing service client (the org's own usage and spend — `/billing/*`). */
  billing: ServiceClient;
  /**
   * Who is asking, built once per turn from the VERIFIED token claims plus the
   * instance switches (routes/agent.ts). Decides which tools are OFFERED this
   * turn (agent-tools `unmetRequirement`); never an access check — every read
   * still rides the caller's token and the owning service re-checks.
   */
  profile: CallerProfile;
  /**
   * The instance-wide outbound-email switch, from platform's AUTHORITATIVE
   * `GET /internal/notify-email/status` (`readInstanceEmailStatus`). Injected
   * rather than imported because it is the one call that does NOT ride the
   * caller's token — it uses ask-agent's service identity — so the tool layer stays
   * honest about it and the suites can drive all three states. Resolves
   * `unknown` (never throws) when platform could not be asked.
   */
  emailStatus: () => Promise<EmailSwitch>;
  /**
   * The turn's model selection — always the Platform model — which the tools
   * that generate IN-PROCESS use, plus who serves it (provider, model id) for the
   * per-call settings and the provider/model a delegated generator is asked for.
   */
  selection: () => ResolvedModelSelection;
  /**
   * Out-of-band request values a tool adds to its peer call — never model input,
   * never logged: the private-repo token for the from-repo tools. There is no
   * key here: Ask answers only with the Platform model.
   */
  defaults: {
    repoToken?: string;
  };
  /**
   * The turn's own abort signal (client disconnect). In-process generations combine
   * it with the AI request timeout (`aiCallSettings`).
   */
  abortSignal?: AbortSignal;
  /**
   * The AUTHENTICATED caller's org id, for the tool inputs that name the caller's
   * org (org settings, compliance attributes). Tenancy itself is never decided
   * here: every forwarded call rides the caller's own token, and the owning
   * service scopes it to the token's org whatever a body says. Injecting the id
   * keeps the model from even proposing a different org on a draft.
   */
  orgId: string;
  /**
   * The AUTHENTICATED caller's user id, never a model input and never put in a
   * result: a tool compares a row's owner with it to say "you" or "another
   * member" without naming anyone (list_reports).
   */
  userId: string;
  /**
   * Reserve one `aiCalls` slot for a generation this service runs IN-PROCESS on
   * the model's behalf. The turn's own slot pays for the agent's reasoning; an
   * extra model invocation must pay its own, exactly as the delegated
   * pipeline/plugin generators do. Resolves null when the org is out of quota
   * (the tool then declines instead of generating). `tool` labels the metric and
   * the usage ledger's `agent-tool:<tool>` feature; `promptVersion` is the
   * generation's own prompt version, recorded on the turn's audit row beside it.
   */
  chargeAiCall: (tool: string, promptVersion?: string) => Promise<AiToolCharge | null>;
  /**
   * The turn's budget of charged generations (`ASK_MAX_TURN_GENERATIONS`). Every
   * generating tool claims one BEFORE it generates and declines when the claim is
   * refused, so one turn can never draw more than the cap in extra slots.
   */
  generations: TurnGenerations;
  /** Output-token cap for in-process generations. */
  maxOutputTokens: number;
  /**
   * Output-token cap for an in-process TEMPLATE draft (ai-core
   * `AI_MAX_OUTPUT_TOKENS`, what pipeline generation gets): a template carries a
   * whole pipeline `props` document, so the per-answer cap would cut it off. It
   * pays its own slot, so the cost bound per slot is pipeline's. Defaults to
   * {@link maxOutputTokens}.
   */
  templateMaxOutputTokens?: number;
  /**
   * When the turn's own deadline falls (epoch ms). A generating tool with less
   * time left than {@link generationTimeoutMs} declines BEFORE it claims or
   * charges anything: a generation the turn would abort mid-flight is one the
   * user pays for and never sees. Unset: no deadline check.
   */
  turnDeadline?: number;
  /** How long one generation may take (internal-http `GENERATION_TIMEOUT_MS`). */
  generationTimeoutMs?: number;
  /** A retrieval happened (`answer_how_to`): how many chunks it returned, for `ask_retrieval_hits`. */
  onRetrieval?: (hits: number) => void;
  /**
   * Whether the CALLER holds a permission. Advisory, never a gate: the tools
   * still draft what the caller cannot apply, because a draft they hand to an
   * admin is the point of drafting (the UI keeps the Apply button visible and
   * inert for the same reason). What this buys is that a propose tool's RESULT
   * can say so, which is what lets the agent finish the thought — "you'll need
   * `pipelines:write`; send this to an admin" — instead of handing back a draft
   * that dead-ends at a greyed-out button.
   *
   * Enforcement is unaffected and lives where it always did: every tool rides
   * the caller's bearer token and each owning service re-checks.
   */
  holdsPermission: (permission: Permission) => boolean;
  /**
   * A proposal naming a field outside the tool's allowlist is the injection
   * signal, so it gets a counter and a log line rather than a
   * silent drop. Injected (not imported) so the tool layer stays free of the
   * metrics/logging runtime and the tests can assert on it.
   */
  onRefusedFields: (tool: string, fields: string[]) => void;
}

/**
 * The caller, as the tools need to know them (rule R5). Built per turn from the
 * VERIFIED token claims (role, tier, features, permissions, superadmin, parent
 * org) and the instance's service switches (platform `/config` serviceFeatures).
 * No PII: no email, username or user id.
 */
export interface CallerProfile {
  role: string;
  tier: PlanTier;
  features: readonly FeatureFlag[];
  permissions: readonly Permission[];
  isSuperAdmin: boolean;
  parentOrgId?: string;
  /**
   * Whether platform's `/config` answered this turn. False: {@link billingEnabled}
   * is a guess (on, so the billing tools stay offered), stated to the model as unknown.
   */
  servicesKnown: boolean;
  /** The instance runs the billing service (`serviceFeatures.billing`). */
  billingEnabled: boolean;
  /**
   * The instance's outbound-email switch as platform's PUBLIC `/config` reports
   * it (`serviceFeatures.email`); null when it could not be read — unknown,
   * never "off". diagnose_notifications' SECONDARY source (its primary is the
   * internal status route, `emailStatus`).
   */
  emailEnabled: boolean | null;
}

/**
 * Which orgs' rows a tool may put in front of the model (rule R6/I6):
 *  - `own-org`: the caller's org only (audit, requests, spend);
 *  - `own-and-parent`: the caller's org and its parent (plugins, rules), plus
 *    system-org catalog rows where the tool reads the catalog;
 *  - `catalog`: instance-wide catalog/docs data that belongs to no org;
 *  - `none`: reads no org data (drafts in process, docs).
 */
export type ToolScope = 'own-org' | 'own-and-parent' | 'catalog' | 'none';

/**
 * An optional service a tool may need the instance to run (its switch is on
 * {@link CallerProfile}). Billing is the only one: compliance always runs.
 */
export type ToolService = 'billing';

/** A tool this caller is not offered, and the first requirement it misses (`permission audit:read`). */
export interface HiddenTool {
  name: string;
  needs: string;
}

/**
 * A tool's declaration (rule R5): what the caller must have for the tool to be
 * OFFERED this turn, and its {@link ToolScope}. Every tool module exports a
 * `xxxToolMeta: Record<string, ToolMeta>` beside its `xxxTools(deps)` builder,
 * one entry per tool; the conformance suite holds every tool to it.
 */
export interface ToolMeta {
  requires?: {
    /** A permission the caller must hold (superadmins hold every one). */
    permission?: Permission;
    /** A plan feature the org must have (superadmins have every one). */
    feature?: FeatureFlag;
    /** An optional service the instance must run. */
    service?: ToolService;
  };
  scope: ToolScope;
}

/** See {@link AgentToolDeps.generations}. */
export interface TurnGenerations {
  /** Claim one generation for `tool`; false once the turn's budget is spent. */
  claim(tool: string): boolean;
  /**
   * A DELEGATED generation's peer kept an `aiCalls` slot on the caller's org
   * (see {@link DelegatedSettlement}). Counted for the turn's `done` event
   * (`slotsCharged`) and recorded on its audit row.
   */
  delegated(tool: string, settled: DelegatedSettlement): void;
}

/**
 * How a delegated generation ended, among those its peer KEPT the slot for
 * (the peer reserves before it calls the model, and keeps the unit once the
 * model was called): `answered` (2xx), `unusable` (502 `AI_OUTPUT_INVALID`: the
 * model answered, not with a usable draft), `cut-off` (sent, then the call timed
 * out or the turn ended under it). A refusal the peer answered BEFORE generating
 * (429, 409, 503, a 400) is not one: nothing was charged.
 */
export type DelegatedSettlement = 'answered' | 'unusable' | 'cut-off';

/**
 * The slot an in-process tool generation holds. The tool MUST `settle()` it on
 * every path (success, failure, abort) — that is where a slot whose request was
 * never sent is refunded and the call's tokens are reported (usage ledger, `ai_tokens_total`,
 * the turn's audit row).
 */
export interface AiToolCharge {
  /** The request is being SENT to the provider: the call is paid for from here on. */
  markConsumed(): void;
  /** Settle once: refund unless consumed, and record the tokens the provider reported. */
  settle(usage: AITokenUsage | undefined): void;
}

/**
 * A resource id the MODEL supplies (it lands in a URL path). Opaque-id charset
 * only: no `/`, no `.` — so neither a slash nor a `..` segment can walk the
 * forwarded request to a different route than the one the tool names.
 */
export const ResourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'must be an opaque id (letters, digits, - or _)');
