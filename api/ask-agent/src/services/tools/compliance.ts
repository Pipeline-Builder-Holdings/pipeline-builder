// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Policy-aware drafting.
 *
 * The platform's differentiator is policy-as-code, and an agent that drafts in
 * ignorance of it is worse than useless: the user asks for a pipeline, gets a
 * confident draft, presses Apply and the create 403s on a rule the assistant
 * never read.
 *
 * `check_compliance` puts the org's own rule set in front of the model, and
 * `checkDraft` is called by every propose tool before it returns — so a draft
 * comes back either COMPLIANT or with the conflicting rule NAMED on the card.
 *
 * Read-only by construction: it posts to `/compliance/validate/{target}/dry-run`,
 * which the compliance service defines as "no audit, no notifications" — the
 * non-dry-run leg writes a compliance-check log row and can fire a block
 * notification to the org, which a draft has no business doing.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import { pickRuleAttributes, RULE_TARGETS, type RuleTarget } from '@pipeline-builder/api-core';
import type { AskToolName } from '@pipeline-builder/api-core/ai-catalog';
import { deployedPipelineNames, replaceNonAlphanumeric } from '@pipeline-builder/pipeline-core';
import { z } from 'zod';

import type { ComplianceFinding, ComplianceNote, PipelineDraftValidation } from '../proposals.js';
import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, unavailableOf, unwrap } from '../tool-helpers.js';
import { CAP, unavailableText } from './shapes.js';

/** What the compliance service answers a dry-run with. */
interface DryRunResult {
  passed?: boolean;
  blocked?: boolean;
  violations?: unknown[];
  warnings?: unknown[];
  rulesEvaluated?: number;
  rulesSkipped?: number;
}

/** Cap on findings carried back — a card lists, it does not dump. */
const MAX_FINDINGS = 20;

/**
 * Keep the four fields that identify a rule and say what it wants. Dropped:
 * `expectedValue` / `actualValue`, which echo arbitrary slices of the document
 * back into the model's context for no diagnostic gain — a tool shapes a read,
 * it does not dump it.
 */
function shapeFindings(raw: unknown[]): ComplianceFinding[] {
  return raw.slice(0, MAX_FINDINGS).map((v) => {
    const f = asRecord(v);
    return {
      ...(typeof f.ruleId === 'string' ? { ruleId: f.ruleId } : {}),
      // A rule author's text: masked and capped (rule R4/R6) — the card shows the same copy.
      ...(typeof f.ruleName === 'string' ? { ruleName: asUntrusted(f.ruleName, CAP.name)! } : {}),
      ...(typeof f.severity === 'string' ? { severity: f.severity.slice(0, CAP.typeName) } : {}),
      message: typeof f.message === 'string' ? asUntrusted(f.message, CAP.message)! : 'Rule violated',
    };
  });
}

/**
 * Dry-run a draft against the org's rules. NEVER throws and never fails the
 * tool that called it: a compliance outage must not turn "here is your draft,
 * unchecked" into "the assistant broke". It comes back `checked: false` with the
 * reason named, and the card says the draft is unverified.
 */
export async function checkDraft(
  deps: Pick<AgentToolDeps, 'compliance'>,
  target: RuleTarget,
  attributes: Record<string, unknown>,
): Promise<ComplianceNote> {
  try {
    const res = await deps.compliance.post(`/compliance/validate/${target}/dry-run`, { attributes });
    const data = unwrap<DryRunResult>(res) ?? {};
    const violations = shapeFindings(asArray(data.violations));
    const warnings = shapeFindings(asArray(data.warnings));
    return {
      checked: true,
      compliant: data.blocked !== true && violations.length === 0,
      blocked: data.blocked === true,
      violations,
      warnings,
      rulesEvaluated: typeof data.rulesEvaluated === 'number' ? data.rulesEvaluated : undefined,
      rulesSkipped: typeof data.rulesSkipped === 'number' ? data.rulesSkipped : undefined,
    };
  } catch (err) {
    return {
      checked: false,
      compliant: false,
      blocked: false,
      violations: [],
      warnings: [],
      unavailable: unavailableText(unavailableOf(err)),
    };
  }
}

/** What the pipeline service's Check answers (`POST /pipelines/validate`). */
interface CheckReport {
  valid?: boolean;
  problems?: unknown[];
}

/**
 * Run the platform's create Check on a pipeline draft — the same checks the
 * create route runs (`POST /pipelines/validate`, which writes nothing) — so the
 * proposal says whether creating it will be refused, and why.
 *
 * A compliance dry-run alone reads as a clean pass for an org with no rules,
 * while the create route can still refuse the draft (one drafted from a Git URL
 * has no source connection: PIPELINE_SOURCE_INVALID). Apply commits straight to
 * create, so the refusal must be on the card before the click.
 *
 * Never throws: an unreachable Check is `checked: false`, and the card says so.
 */
export async function checkPipelineDraft(
  deps: Pick<AgentToolDeps, 'pipeline'>,
  props: unknown,
  description?: string,
): Promise<PipelineDraftValidation> {
  const p = asRecord(props);
  const project = typeof p.project === 'string' ? p.project : '';
  return runPipelineCheck(() => deps.pipeline.post('/pipelines/validate', {
    project,
    props,
    // The visibility Apply creates it with (proposal-commit's commitCreate).
    visibility: 'private',
    ...(description ? { description } : {}),
  }), 'Refused by the create check', 'the create check is unavailable');
}

/**
 * Run the platform's UPDATE Check on a drafted pipeline edit — what
 * `PUT /pipelines/:id` runs before it writes (`POST /pipelines/validate?id=`,
 * which writes nothing): the frozen-identity rule, the contract and template
 * checks, plugin resolution. `payload` is exactly the body Apply sends (the
 * proposal's changed fields), so a refusal is on the card before the click.
 *
 * Never throws: an unreachable Check is `checked: false`, and the card says so.
 */
export async function checkPipelineEdit(
  deps: Pick<AgentToolDeps, 'pipeline'>,
  id: string,
  payload: Record<string, unknown>,
): Promise<PipelineDraftValidation> {
  return runPipelineCheck(
    () => deps.pipeline.post(`/pipelines/validate?id=${encodeURIComponent(id)}`, payload),
    'Refused by the update check',
    'the update check is unavailable',
  );
}

/** Post one Check and shape its answer: the problems as `{ field?, code?, message }`, capped. */
async function runPipelineCheck(
  post: () => Promise<unknown>,
  fallbackMessage: string,
  unavailable: string,
): Promise<PipelineDraftValidation> {
  try {
    const data = unwrap<CheckReport>(await post()) ?? {};
    const errors = asArray(data.problems).slice(0, MAX_FINDINGS).map((raw) => {
      const pr = asRecord(raw);
      const details = asRecord(pr.details);
      return {
        ...(typeof details.field === 'string' ? { field: details.field } : {}),
        ...(typeof details.code === 'string' ? { code: details.code } : {}),
        message: typeof pr.message === 'string' ? pr.message : fallbackMessage,
      };
    });
    return { checked: true, valid: data.valid !== false && errors.length === 0, errors };
  } catch (err) {
    return { checked: false, errors: [], unavailable: `${unavailable}: ${unavailableText(unavailableOf(err))}` };
  }
}

/** The caller's org pipeline identity per turn (its tool deps): one read, null when unreadable. */
const identityByTurn = new WeakMap<object, Promise<string | null>>();

/** The caller's org pipeline identity (`GET /pipelines/identity`: its slug, a team's `<root>-<team>`), or null. */
function callerPipelineOrganization(deps: Pick<AgentToolDeps, 'pipeline'>): Promise<string | null> {
  let identity = identityByTurn.get(deps);
  if (!identity) {
    identity = deps.pipeline.get('/pipelines/identity')
      .then((res) => {
        const organization = unwrap<{ organization?: unknown }>(res)?.organization;
        return typeof organization === 'string' && organization ? organization : null;
      })
      .catch(() => null);
    identityByTurn.set(deps, identity);
  }
  return identity;
}

/**
 * Attributes a drafted PIPELINE is judged on — the document the create route
 * judges (pipeline-write `createOnePipeline`): the organization is the CALLER's
 * org identity, whatever the draft or the model says (the create overrides it
 * too; the draft's own only when the identity can't be read), the project its
 * slot (`spring-boot` → `spring_boot`), the pipeline name the derived one, and
 * visibility `private` (what the Ask panel commits).
 */
export async function pipelineAttributes(deps: Pick<AgentToolDeps, 'pipeline'>, props: unknown): Promise<Record<string, unknown>> {
  const p = asRecord(props);
  const own = typeof p.organization === 'string' && p.organization ? p.organization : undefined;
  const organization = (await callerPipelineOrganization(deps)) ?? own;
  const judged = { ...p, ...(organization ? { organization } : {}) };
  const project = typeof p.project === 'string' && p.project ? p.project : undefined;
  let pipelineName = typeof p.pipelineName === 'string' && p.pipelineName ? p.pipelineName : undefined;
  if (project && organization) {
    try {
      pipelineName = deployedPipelineNames({ pipelineName: pipelineName ?? null, project, organization, props: judged }).pipelineName;
    } catch {
      // Not derivable (an unresolvable `{{ … }}` project): judged as drafted.
    }
  }
  return pickRuleAttributes('pipeline', {
    project: project ? replaceNonAlphanumeric(project, '_').toLowerCase() : p.project,
    organization: organization?.toLowerCase(),
    pipelineName,
    props: judged,
    visibility: 'private',
  });
}

/**
 * Attributes a drafted PLUGIN is judged on: its spec. The image facts
 * (`signed`, `scanned`, `vuln*`, `runAsRoot`, `packages`) do not exist until the
 * async build has pushed and scanned the image, so rules reading them are judged
 * against absent values here and are re-checked for real by the build worker.
 * That is what `rulesSkipped` in the note is for.
 */
export function pluginAttributes(config: unknown): Record<string, unknown> {
  return { ...asRecord(config), visibility: 'private' };
}

/** What each tool needs to be offered, and whose rows it reads (rule R5). */
export const complianceToolMeta = {
  // A policy dry-run (compliance:read). Compliance has no instance switch (the
  // service always runs and saves are always checked), so permission alone gates it.
  // Its findings name the org's own rules, its parent's propagated ones and the
  // system catalog's subscribed ones — the set the dry-run evaluates.
  check_compliance: { requires: { permission: 'compliance:read' }, scope: 'own-and-parent' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

/** The `check_compliance` read tool. */
export function complianceTools(deps: AgentToolDeps): ToolSet {
  return {
    check_compliance: tool({
      description:
        "Dry-run a pipeline or plugin configuration against the organization's compliance rules and report "
        + 'which rules it violates. READ-ONLY: it records nothing and notifies nobody. Use it before answering '
        + '"would this be allowed?", and to explain a blocked create. Image facts (signed/scanned/vulnerability '
        + 'counts) are unknown until a plugin has been built, so rules reading them are counted in rulesSkipped.',
      inputSchema: z.object({
        target: z.enum(RULE_TARGETS).describe('Which rule set to evaluate against'),
        attributes: z
          .record(z.string(), z.any())
          .describe('The configuration to judge: a pipeline props document, or a plugin spec'),
      }),
      // The caller's org is NOT an input — the dry-run is scoped by the
      // forwarded user token, so the rules evaluated are always the
      // authenticated org's (and its parent's inherited ones), never an org the
      // model names.
      execute: async ({ target, attributes }) => {
        const note = await checkDraft(deps, target, target === 'pipeline'
          ? await pipelineAttributes(deps, asRecord(attributes).props ?? attributes)
          : pluginAttributes(attributes));
        return { compliance: note };
      },
    }),
  } satisfies Record<keyof typeof complianceToolMeta, unknown>;
}
