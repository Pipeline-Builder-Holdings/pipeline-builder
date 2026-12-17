// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * THE PROPOSAL CONTRACT.
 *
 * Every `propose_*` agent tool returns one of these objects, and the route
 * forwards it verbatim as an SSE `{ type: 'proposal', data }` event. It is the
 * whole interface between this service and the Ask panel's review card: the UI
 * renders the shape and, on Apply, commits it THROUGH THE USER'S OWN SESSION.
 * Nothing here is written by the agent.
 *
 * Two families:
 *
 *  - CREATE proposals (`pipeline` | `plugin` | `template`) carry a whole new
 *    document.
 *  - CHANGE proposals (everything else) carry BOTH sides — `current` and
 *    `proposed`, keyed by the same field names, plus `changedFields`. The commit
 *    payload is exactly `pick(proposed, changedFields)`: a field the model
 *    slipped in that the card never rendered is structurally unappliable,
 *    because it is not in `changedFields` and so is never picked: the reviewed
 *    diff IS the commit payload, expressed as a type.
 *
 * The approved diff must be the applied diff, and the SERVER enforces it: an
 * edit proposal carries `baseUpdatedAt`, the `updatedAt` of the read it was
 * drafted against, and the UI sends it as the update's `expectedUpdatedAt`. If
 * the entity changed in any way since the draft, the update route answers 412
 * PRECONDITION_FAILED and writes nothing — no window between a client-side
 * re-read and the write. `current` remains the baseline the UI re-reads against
 * first, so it can name WHICH reviewed field moved before even trying.
 *
 * `provenance` is the AI-provenance stamp: the commit records
 * `details: { proposedBy: 'ask-agent' }` so the hash-chained audit trail can
 * tell "the admin changed this" from "an AI drafted it and the admin applied it".
 */

import { ASK_AGENT_PROPOSER, ASK_PROPOSAL_COMMIT_ROUTES } from '@pipeline-builder/api-core';
import type {
  AskProposalKind, AskProposalProvenance, ComplianceExemptionRequest, OrgSettingRequest, OrgSettingValue, ReportDefinitionDraft, ReportEditField,
  ReportEditState, ReportSectionId,
} from '@pipeline-builder/api-core';
import type { TemplateDraftValidation } from '@pipeline-builder/pipeline-core';
import type { DownstreamErrorDetails } from './downstream-error.js';
import type { Unavailable } from './tool-helpers.js';

/**
 * Stamped into every proposal; the UI passes it to the create/update call's
 * audit details. The literal itself lives in api-core's shared
 * `ask-proposals` module so this service and the browser's
 * confirm handler cannot drift into two spellings of it — a typo would produce
 * an unqueryable audit trail rather than a compile error.
 */
export const ASK_PROVENANCE: AskProposalProvenance = { proposedBy: ASK_AGENT_PROPOSER };

/** Which service, verb and route commits a change proposal, and what it needs. */
export interface CommitTarget {
  service: 'pipeline' | 'plugin' | 'platform' | 'compliance' | 'reporting';
  method: 'POST' | 'PUT' | 'PATCH';
  /** Path template with `:id` where the proposal's `id` goes. */
  path: string;
  /** The capability the USER must hold — the UI hides/disables Apply without it. */
  permission: string;
}

/**
 * The commit target for `kind` through its `method` route, read from api-core's
 * `ASK_PROPOSAL_COMMIT_ROUTES` — the table the proposal token is signed from and
 * every proposable route verifies against — so a draft cannot name a route the
 * verifier does not know. Throws at module load for a pair the table lacks.
 */
export function commitTargetFor(kind: AskProposalKind, method: CommitTarget['method'], permission: string): CommitTarget {
  const row = ASK_PROPOSAL_COMMIT_ROUTES[kind].find((r) => r.method === method);
  if (!row) throw new Error(`No ${method} commit route for proposal kind ${kind}`);
  return { service: row.service, method: row.method, path: row.route, permission };
}

/** One rule the org's policy engine raised against a draft. */
export interface ComplianceFinding {
  ruleId?: string;
  ruleName?: string;
  message: string;
  severity?: string;
}

/**
 * The policy verdict attached to a draft (the agent must not draft in ignorance
 * of policy-as-code). `checked: false` means the dry-run could not
 * run — the draft is returned with the reason NAMED rather than silently
 * presented as compliant.
 */
export interface ComplianceNote {
  checked: boolean;
  /** Passed with nothing blocking. Meaningless when `checked` is false. */
  compliant: boolean;
  blocked: boolean;
  violations: ComplianceFinding[];
  warnings: ComplianceFinding[];
  /** How many of the org's rules ran, and how many could not be judged on a draft. */
  rulesEvaluated?: number;
  rulesSkipped?: number;
  /** Present only when `checked` is false: why, in shaped terms (never a downstream body). */
  unavailable?: string;
}

/** Fields shared by every proposal the agent can emit. */
interface ProposalBase {
  provenance: AskProposalProvenance;
  /** Short human sentence for the card ("adds a test stage before deploy"). */
  description?: string;
  /**
   * Fields the model asked to change that are NOT in the tool's
   * allowlist. Always present (empty when clean) — a non-empty array is the
   * injection signal and is surfaced on the card, not silently dropped.
   */
  refusedFields: string[];
  /** Set when the tool declined (quota, not found, validation); no other field is meaningful. */
  error?: string;
}

// -- CREATE proposals ---------------------------------------------------------

/**
 * The platform's create Check on a pipeline draft (`POST /pipelines/validate`,
 * which writes nothing): the same checks the create route runs. `valid: false`
 * means creating it as drafted will be refused, with the reasons in `errors`.
 * `checked: false` (with `unavailable`) when the Check could not be run.
 */
export interface PipelineDraftValidation {
  checked: boolean;
  valid?: boolean;
  errors: Array<{ field?: string; code?: string; message: string }>;
  unavailable?: string;
}

export interface PipelineProposal extends ProposalBase {
  kind: 'pipeline';
  props?: unknown;
  keywords?: string[];
  /** Repository analysis summary, when drafted from a Git URL. */
  analysis?: unknown;
  compliance?: ComplianceNote;
  /** Whether the create route would accept the draft as it stands. */
  validation?: PipelineDraftValidation;
  /**
   * The instantiate route's graded plugin findings (an unscanned or flagged
   * plugin version a step resolves to) — warnings, never refusals. Present only
   * when the route returned some, so the card can show them before Apply.
   */
  pluginWarnings?: PipelinePluginWarning[];
}

/** One graded finding about a step's plugin (pipeline's `PluginWarning`). */
export interface PipelinePluginWarning {
  stepKey: string;
  plugin: string;
  code?: string;
  severity: string;
  message: string;
  suggestedVersion?: string;
}

export interface PluginProposal extends ProposalBase {
  kind: 'plugin';
  config?: unknown;
  dockerfile?: string;
  analysis?: unknown;
  compliance?: ComplianceNote;
}

export interface TemplateProposal extends ProposalBase {
  kind: 'template';
  template?: unknown;
  /**
   * Template-engine verdict from pipeline-core's `validateTemplateDraft`: parse
   * errors anywhere in the body, reserved/unknown scope roots, reference cycles,
   * undeclared `{{ vars.NAME }}`, and unusable or unused declared inputs.
   * `valid: false` means the draft should not be offered as it stands.
   */
  validation?: TemplateDraftValidation;
  compliance?: ComplianceNote;
}

// -- CHANGE proposals ---------------------------------------------------------

/**
 * An edit to an existing entity. `current` and `proposed` are keyed by the SAME
 * top-level names as `changedFields`; `changedPaths` names the leaves that
 * differ inside any object-valued field, purely so the card can render a
 * fine-grained diff of a big `props` blob.
 */
export interface EditProposal extends ProposalBase {
  kind: 'pipeline-edit' | 'plugin-edit' | 'template-edit';
  /** The entity's id — goes into `commit.path`'s `:id`. */
  id: string;
  /** Human label for the card ("node-ci"). */
  target: string;
  changedFields: string[];
  current: Record<string, unknown>;
  proposed: Record<string, unknown>;
  changedPaths: string[];
  commit: CommitTarget;
  compliance?: ComplianceNote;
  /**
   * The `updatedAt` of the read the diff was drafted against (ISO string). The
   * UI sends it as `expectedUpdatedAt` on the commit, so a change landing after
   * the draft is a 412 from the update route, never a silent clobber. Absent
   * only when the read carried no timestamp — the commit is then guarded by the
   * client-side re-read alone.
   */
  baseUpdatedAt?: string;
  /**
   * Template edits: the merged document's template-engine verdict. Pipeline
   * edits: the platform's UPDATE Check (`POST /pipelines/validate?id=`) on
   * exactly the body Apply sends — `checked: false` when it could not be run.
   */
  validation?: TemplateDraftValidation | PipelineDraftValidation;
  /**
   * Secret positions (`props.stages[0].steps[1].env.API_KEY`) the edit gives a
   * value the ASSISTANT wrote, where the entity held none. Set only when
   * non-empty, so the card can call them out: the reviewer is the one who
   * vouches for a model-authored secret. (Overwriting an existing secret is
   * refused outright — see the edit tools.)
   */
  addedSecrets?: string[];
  /**
   * Secret positions (dotted paths, e.g. `props.stages[1].steps[0].env.NPM_TOKEN`)
   * whose value was restored from a placeholder the CURRENT document holds at a
   * different path — the model moved it. Legitimate when a step moved; worth a
   * look when it did not, because the secret now reaches a different step. Absent
   * when nothing moved.
   */
  relocatedSecrets?: string[];
}

/**
 * An org-settings change. Same diff contract, but the proposable fields, their
 * value domains and the routes that apply them all come from api-core's shared
 * `ask-proposals` allowlist — the same module the browser's confirm handler
 * reads, so there is exactly one policy.
 *
 * Every allowlisted setting is a scalar with a closed shape, so there is no
 * nested `changedPaths` to render: `changedFields` (allowlist keys) is the whole
 * diff. `requests` is the commit payload, already grouped one-per-surface and
 * translated from proposal keys back to each API's own field names.
 */
export interface OrgSettingsProposal extends ProposalBase {
  kind: 'org-settings-edit';
  /** The AUTHENTICATED caller's org — never model-supplied. */
  id: string;
  target: string;
  /** Allowlist keys (`<surface>.<field>`) that actually change. */
  changedFields: string[];
  current: Record<string, OrgSettingValue | null>;
  proposed: Record<string, OrgSettingValue>;
  /** Human label per changed key, for the review card. */
  labels: Record<string, string>;
  /** One request per surface: method, path, permission and body. THE commit payload. */
  requests: readonly OrgSettingRequest[];
  /**
   * Allowlisted keys whose VALUE was outside the declared domain. Reported
   * apart from `refusedFields`: a bad value is a drafting mistake, an unknown
   * field is the injection signal.
   */
  invalidFields: string[];
  /**
   * Allowlisted keys dropped because their CURRENT value could not be read, so
   * there is no baseline for the confirm handler to re-read against.
   */
  unreadableFields: string[];
  /** Why each of {@link unreadableFields} could not be read (our fixed wording, with the permission it needs). */
  unreadableReasons: Record<string, string>;
}

// -- REMEDIATION proposals ----------------------------------------------------

/**
 * A plugin-install change filed into the org's EXISTING approval queue
 * (`POST /plugins/installs/:id/change-requests`). Creating the request is itself
 * a write — it stores a pending change on the install, audits it and notifies
 * approvers — so the agent proposes it and the user's session files it.
 */
export interface InstallChangeProposal extends ProposalBase {
  kind: 'install-change-request';
  /** The install row id — goes into `commit.path`'s `:id`. */
  id: string;
  /** `publisher/name`. */
  target: string;
  changedFields: string[];
  current: Record<string, unknown>;
  proposed: Record<string, unknown>;
  changedPaths: string[];
  commit: CommitTarget;
  /** Free-text note that travels to the approver with the request. */
  note?: string;
  /** Why this upgrade: the advisories/flags the current resolution carries. */
  clears?: Array<{ id?: string; severity?: string; summary?: string; fixedVersion?: string | null }>;
}

/**
 * A compliance exemption filed into the org's EXISTING review queue
 * (`POST /compliance/exemptions`, reviewed by an admin via `PUT /:id/review`).
 * Filing is a write (a pending row + notification), so the agent proposes it.
 */
export interface ExemptionRequestProposal extends ProposalBase {
  kind: 'compliance-exemption-request';
  /** Rule + entity label for the card. */
  target: string;
  /** Exactly the `POST /compliance/exemptions` body — the shared wire contract,
   *  so this proposal cannot drift from what the compliance service accepts. */
  request: ComplianceExemptionRequest;
  commit: CommitTarget;
}

// -- REPORT proposals ---------------------------------------------------------

/**
 * A new stakeholder report definition (`POST /reports/stakeholder/definitions`).
 * Editing, pausing and resuming one is a {@link ReportEditProposal}; Ask never
 * deletes a report.
 *
 * `draft` is api-core's {@link ReportDefinitionDraft}, and the card commits
 * exactly `buildReportDefinitionRequest(draft)` — the request the reporting route
 * validates with the same shared schema, with auto-send off and no AI provider
 * by type. Recipients are the org's EXISTING, confirmed recipients, by id, shown
 * by display name only (never an address).
 */
export interface ReportProposal extends ProposalBase {
  kind: 'report';
  draft: ReportDefinitionDraft;
  /** Display names for `draft.recipientIds`, in the same order. Never an address. */
  recipients: Array<{ id: string; name: string }>;
  /** The draft's sections the org's plan lacks the feature for: kept, and shown locked. */
  lockedSections: ReportSectionId[];
  /** Plain sentences for the card (an org default applies, a check could not run). */
  notices?: string[];
  /** Set only when the duplicate-name check could not read the org's reports. */
  duplicateCheck?: { unavailable: Unavailable };
  /** `reports:write`, or `reports:rollup` for a rollup draft (it needs both). */
  commit: CommitTarget;
}

/**
 * A change to an existing stakeholder report definition
 * (`PUT /reports/stakeholder/definitions/:id`): the diff contract of
 * {@link EditProposal}, with both sides as api-core's {@link ReportEditState}.
 *
 * Apply sends `buildReportDefinitionPatch(current, proposed)` (only the changed
 * fields; `changedFields` is its keys) plus `expectedUpdatedAt: baseUpdatedAt`, so
 * a report that changed since the draft is a 412 and nothing is written. What
 * applying needs is `reportEditPermissions(current, proposed, changedFields)`:
 * `reports:write`, plus `reports:rollup` for a new rollup scope, plus
 * `reports:publish` for new recipients on an auto-sending report.
 *
 * Auto-send, the AI provider and the owner are not fields of either side, so a
 * draft cannot change them. `current.autoSend` is carried only because it decides
 * what changing the recipients needs.
 */
export interface ReportEditProposal extends ProposalBase {
  kind: 'report-edit';
  /** The definition's id — goes into `commit.path`'s `:id`. */
  id: string;
  /** The report's name for the card (untrusted text, capped and marked). */
  target: string;
  changedFields: ReportEditField[];
  current: ReportEditState;
  proposed: ReportEditState;
  /** Always empty: every report field is a whole value. Kept for the shared diff contract. */
  changedPaths: string[];
  /**
   * A display name for each recipient id either side lists, when the edit touches
   * the recipients (never an address). An id that is no longer on the org's list
   * reads "No longer on the recipient list".
   */
  recipientNames: Record<string, string>;
  /** The proposed sections the org's plan lacks the feature for: kept, and shown locked. */
  lockedSections: ReportSectionId[];
  /** Plain sentences for the card (another member owns it, a rollup needs the owner's grant, sections reset). */
  notices?: string[];
  /** The `updatedAt` of the definition read; Apply sends it as `expectedUpdatedAt`. */
  baseUpdatedAt?: string;
  /** PUT `/reports/stakeholder/definitions/:id` under `reports:write` (more per `reportEditPermissions`). */
  commit: CommitTarget;
}

/** Every reviewable draft the Ask agent can emit. */
export type AskProposal =
  | PipelineProposal
  | PluginProposal
  | TemplateProposal
  | EditProposal
  | OrgSettingsProposal
  | InstallChangeProposal
  | ExemptionRequestProposal
  | ReportProposal
  | ReportEditProposal;

export type ProposalKind = AskProposal['kind'];

/**
 * The kinds this service emits are exactly api-core's (the table the browser and
 * the appliability check read): a kind added on one side only fails to compile.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const PROPOSAL_KINDS_MATCH: Same<ProposalKind, AskProposalKind> = true;

/**
 * The tool's uniform "I did not draft it" answer: same envelope, `error` set and
 * nothing else meaningful. The UI renders it as a refusal, not a failed draft.
 */
export interface DeclinedProposal {
  kind: ProposalKind;
  error: string;
  /**
   * The peer's ErrorCode when a REPOSITORY read was refused (REPOSITORY_NOT_ACCESSIBLE,
   * REPOSITORY_RATE_LIMITED, …) and its allowlisted details (the stored-token
   * offer, a reason), so the card can say how the repository could be read.
   * Absent otherwise.
   */
  code?: string;
  details?: DownstreamErrorDetails;
  /** Set when a read the draft needed could not be done: why, structured (rule R2). */
  unavailable?: Unavailable;
  refusedFields: string[];
  provenance: AskProposalProvenance;
}

/** Build a {@link DeclinedProposal}. */
export function declined(
  kind: ProposalKind,
  error: string,
  refusal?: { code?: string; details?: DownstreamErrorDetails; unavailable?: Unavailable },
): DeclinedProposal {
  return {
    kind,
    error,
    ...(refusal?.code ? { code: refusal.code } : {}),
    ...(refusal?.details ? { details: refusal.details } : {}),
    ...(refusal?.unavailable ? { unavailable: refusal.unavailable } : {}),
    refusedFields: [],
    provenance: ASK_PROVENANCE,
  };
}
