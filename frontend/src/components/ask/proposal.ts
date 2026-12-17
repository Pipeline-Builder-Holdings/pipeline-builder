// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The browser half of the Ask agent's propose/confirm contract: the shape a
 * proposal arrives in, and how the card presents each kind. Nothing here
 * writes — a proposal is data until the user commits it (`proposal-commit.ts`),
 * through their own session and their own permissions.
 *
 * The wire shape is `api/ask-agent/src/services/proposals.ts` (`AskProposal`). It is
 * mirrored here as an all-optional structural type on purpose: what arrives is
 * JSON off an SSE stream, so every field is read defensively and an unknown
 * `kind` renders nothing rather than crashing the transcript.
 *
 * Three families of kind:
 *  - CREATE (`pipeline`, `plugin`, `template`) — a drafted document, reviewed
 *    as a spec.
 *  - CHANGE (`*-edit`, `org-settings-edit`) — a drafted CHANGE, reviewed as a
 *    CURRENT -> PROPOSED diff. These carry both sides plus `changedFields`, and
 *    the diff the user sees is literally the payload that gets sent.
 *    `org-settings-edit` is the one whose fields are enumerated centrally:
 *    both sides are keyed by the shared allowlist's `<surface>.<field>` keys
 *    (`@pipeline-builder/api-core/ask-proposals`), which also supplies the
 *    label, the value shape, the permission and the route — so this file never
 *    re-states any of them, and `changedFields` is not consulted for that kind.
 *  - REMEDIATION (`install-change-request`, `compliance-exemption-request`) —
 *    the platform already has an approval queue for these, so committing FILES
 *    A REQUEST into it. The user requests; an approver who was never in the
 *    conversation decides. The one exception is an install change that needs
 *    no approver for this member: the queue route refuses it, so the draft
 *    names the install's own PATCH and the commit applies it
 *    ({@link installCommitMode}).
 *  - REPORT (`report`) — a drafted stakeholder report definition. Reviewed as
 *    the definition it creates; the draft is re-read against the shared report
 *    catalog here ({@link reportDraft}), and the commit sends only
 *    `buildReportDefinitionRequest` of that re-read draft.
 *  - REPORT CHANGE (`report-edit`) — a CHANGE kind whose two sides are re-read
 *    through the same catalog ({@link reportEditSides}). Its rows are the keys of
 *    `buildReportDefinitionPatch(current, proposed)`, labelled and valued from the
 *    catalog, and that patch is exactly what Apply sends.
 */

import {
  ASK_AGENT_PROPOSER, ASK_PROPOSAL_PERMISSION, diffOrgSettings, pickAllowed,
  type OrgSettingChange, type OrgSettingKey, type OrgSettingPatch,
} from '@pipeline-builder/api-core/ask-proposals';
import {
  REPORT_CADENCE_LABELS, REPORT_SCOPE_KIND_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, WEEK_START_LABELS,
  buildReportDefinitionPatch, readReportDefinitionDraft, readReportEditState, reportEditPermissions,
  type ReportDefinitionDraft, type ReportDefinitionPatchRequest, type ReportEditState,
} from '@pipeline-builder/api-core/report-catalog';
import type { COMPLIANCE_EXEMPTION_LIMITS } from '@pipeline-builder/api-core';
import { INSTALL_CHANGE_NOTE_MAX } from '@pipeline-builder/api-core/wire-vocabulary';
import { FileText, GitBranch, LayoutTemplate, Package, PackageCheck, Settings, ShieldCheck } from 'lucide-react';
import type { Permission } from '@pipeline-builder/api-core/permissions';
import type { LucideIcon } from 'lucide-react';
import type { StoredTokenChoice } from '@/components/pipeline/stored-token';
import { REPORTS_STAKEHOLDER_HREF } from '@/lib/report-links';
import type { DiffRow, ProposalDiff } from './proposal-diff';
import { computeProposalDiff, describeValue, redactionFor } from './proposal-diff';

export type ProposalKind =
  | 'pipeline'
  | 'plugin'
  | 'template'
  | 'pipeline-edit'
  | 'plugin-edit'
  | 'template-edit'
  | 'org-settings-edit'
  | 'install-change-request'
  | 'compliance-exemption-request'
  | 'report'
  | 'report-edit';

/** Where a change proposal commits, as the tool declares it (mirrors `CommitTarget`). */
interface CommitTarget {
  service?: string;
  method?: string;
  /** Route template; this is what selects the typed client the browser calls. */
  path?: string;
  /** `Permission`, not a string: api-core's `CommitTarget` — the contract this
   *  mirrors — types it that way, and the value comes from the proposal table
   *  there rather than from the model's output. */
  permission?: Permission;
}

/** The org's policy verdict on a draft (mirrors `ComplianceNote`). */
export interface ComplianceNote {
  checked?: boolean;
  compliant?: boolean;
  blocked?: boolean;
  violations?: Array<{ ruleId?: string; ruleName?: string; message?: string; severity?: string }>;
  warnings?: Array<{ ruleId?: string; ruleName?: string; message?: string; severity?: string }>;
  /**
   * How many of the org's rules ran, and how many could not be judged on a
   * draft. The producer has always sent both; this mirror omitted them, so a
   * verdict with rules left unjudged rendered as an unqualified pass.
   */
  rulesEvaluated?: number;
  rulesSkipped?: number;
  unavailable?: string;
}

/**
 * Why a drafted template or pipeline would be refused by the create route. A
 * pipeline's comes from the platform's create Check: `checked: false` (with
 * `unavailable`) when that Check could not be run.
 */
export interface TemplateValidationNote {
  checked?: boolean;
  valid?: boolean;
  unavailable?: string;
  errors?: Array<{ field?: string; code?: string; message?: string }>;
  cycles?: string[][];
  undeclaredVars?: string[];
}

/** A reviewable draft the agent produced (nothing is written until the user commits). */
export interface Proposal {
  kind: ProposalKind;
  description?: string;
  /**
   * `{ proposedBy: ASK_AGENT_PROPOSER }` — the wire marker every tool stamps.
   * Carried for completeness; the panel does not gate on it, because a card in
   * this panel is agent-drafted by construction and a marker the stream itself
   * supplies could not prove otherwise.
   */
  provenance?: { proposedBy?: string };
  /** Fields the TOOL refused (outside its allowlist): the injection signal. */
  refusedFields?: string[];
  /**
   * Paths where a redacted secret's placeholder was restored somewhere OTHER
   * than where it came from — the stored secret would be copied to a new field
   * on apply. Shown as a warning, so the move is a choice the reviewer makes.
   */
  relocatedSecrets?: string[];
  /** The tool declined (quota, not found, validation); nothing else is meaningful. */
  error?: string;
  /** On a decline whose REPOSITORY read was refused: the peer's ErrorCode (REPOSITORY_NOT_ACCESSIBLE, …). */
  code?: string;
  /** Its allowlisted details: whether the org's stored GitHub token could read the repository. */
  details?: { storedToken?: StoredTokenChoice };

  // -- CREATE ---------------------------------------------------------------
  props?: Record<string, unknown>;
  config?: Record<string, unknown>;
  dockerfile?: string;
  template?: Record<string, unknown>;
  validation?: TemplateValidationNote;
  compliance?: ComplianceNote;

  // -- CHANGE / remediation -------------------------------------------------
  /** The entity's id (goes into the commit route's `:id`). */
  id?: string;
  /** Human label for the card ("node-ci", "acme/scanner"). */
  target?: string;
  /** The state the diff was rendered against — re-read before the commit lands. */
  current?: Record<string, unknown>;
  /**
   * `*-edit` kinds: the `updatedAt` of the read the draft was made against.
   * Sent as the update's `expectedUpdatedAt`, so the server refuses (412) a
   * write to an entity that changed since the draft.
   */
  baseUpdatedAt?: string;
  /** The drafted state. Only fields named in `changedFields` can be applied. */
  proposed?: Record<string, unknown>;
  /** The fields the tool declares it changed. An allowlist, not a hint. */
  changedFields?: string[];
  /** Leaf paths inside object-valued fields, for a finer-grained read of a big blob. */
  changedPaths?: string[];
  /** Single commit target (`*-edit`, `install-change-request`, exemption). */
  commit?: CommitTarget;
  /** Free-text note filed with an install change request. */
  note?: string;
  /** What the proposed upgrade clears. */
  clears?: Array<{ id?: string; severity?: string; summary?: string; fixedVersion?: string | null }>;
  /** `compliance-exemption-request`: exactly the create body. */
  request?: Record<string, unknown>;

  // -- org-settings-edit ----------------------------------------------------
  // The wire also carries `labels` (a per-key display name) and `requests` (the
  // planned per-surface bodies). Neither is read here, deliberately: the label
  // and the body both come from the SHARED allowlist this file already imports,
  // and a commit body that arrived over the stream would be a payload the user
  // reviewed only by proxy. Re-deriving them is what makes rule 3 hold on this
  // side of the wire rather than being asserted on the other.
  /** Allowlisted keys the tool drafted with a value outside the declared domain. */
  invalidFields?: string[];
  /** Allowlisted keys dropped because their CURRENT value could not be read. */
  unreadableFields?: string[];
  /** Why each of {@link unreadableFields} could not be read (`needs compliance:read`), by key. */
  unreadableReasons?: Record<string, string>;

  // -- report ---------------------------------------------------------------
  /** The drafted definition (api-core `ReportDefinitionDraft`); re-read by {@link reportDraft}. */
  draft?: Record<string, unknown>;
  /** Display names for the draft's recipient ids. Never an address: one that looks like one is not shown. */
  recipients?: Array<{ id?: unknown; name?: unknown }>;
  /** Sections of the draft the organization cannot see without a feature it lacks (they render locked). */
  lockedSections?: string[];
  /** Plain sentences the tool attached ("couldn't check for an existing report with this name"). */
  notices?: string[];

  // -- report-edit ----------------------------------------------------------
  /**
   * Display names by recipient id, for either side's recipients. Never an
   * address: one that looks like one is not shown. A removed recipient reads
   * "No longer on the recipient list".
   */
  recipientNames?: Record<string, unknown>;
}

/** Per-kind card presentation + the dashboard the change lands on. */
export interface ProposalMeta {
  label: string;
  icon: LucideIcon;
  createLabel: string;
  /** The button's in-flight label. */
  busyLabel: string;
  /** What the line beside a ready button says. */
  reviewHint: string;
  href: string;
  createdText: string;
  /**
   * The permission the panel requires BEFORE looking at anything on the wire.
   * `org-settings-edit` has none of its own: its fields span three services, so
   * the requirement is the union of the surfaces the reviewed fields touch.
   */
  permission?: Permission;
  /**
   * The commit files a REQUEST into an existing approval queue instead of
   * writing. The card says so, because "Apply" would be a lie: an approver who
   * was not in this conversation decides.
   */
  filesRequest?: boolean;
}

const CREATE_VERBS = { busyLabel: 'Creating…', reviewHint: 'Review before creating' } as const;
const APPLY_VERBS = { busyLabel: 'Applying…', reviewHint: 'Review before applying' } as const;
const REQUEST_VERBS = { busyLabel: 'Requesting…', reviewHint: 'Review before requesting' } as const;

export const PROPOSAL_META: Record<ProposalKind, ProposalMeta> = {
  pipeline: { label: 'Proposed pipeline', icon: GitBranch, createLabel: 'Create pipeline', ...CREATE_VERBS, href: '/dashboard/pipelines', createdText: 'Created — open pipelines', permission: 'pipelines:write' },
  plugin: { label: 'Proposed plugin', icon: Package, createLabel: 'Create plugin', ...CREATE_VERBS, href: '/dashboard/plugins', createdText: 'Build queued — open plugins', permission: 'plugins:write' },
  template: { label: 'Proposed template', icon: LayoutTemplate, createLabel: 'Create template', ...CREATE_VERBS, href: '/dashboard/templates', createdText: 'Created — open templates', permission: 'templates:write' },

  'pipeline-edit': { label: 'Proposed pipeline change', icon: GitBranch, createLabel: 'Apply change', ...APPLY_VERBS, href: '/dashboard/pipelines', createdText: 'Applied — open pipelines', permission: 'pipelines:write' },
  'plugin-edit': { label: 'Proposed plugin change', icon: Package, createLabel: 'Apply change', ...APPLY_VERBS, href: '/dashboard/plugins', createdText: 'Applied — open plugins', permission: 'plugins:write' },
  'template-edit': { label: 'Proposed template change', icon: LayoutTemplate, createLabel: 'Apply change', ...APPLY_VERBS, href: '/dashboard/templates', createdText: 'Applied — open templates', permission: 'templates:write' },
  'org-settings-edit': { label: 'Proposed organization setting', icon: Settings, createLabel: 'Apply setting', ...APPLY_VERBS, href: '/dashboard/settings?tab=organization', createdText: 'Applied — open settings' },

  'install-change-request': {
    label: 'Proposed install change',
    icon: PackageCheck,
    // Requests, not applies: `plugin_installs:manage` decides, in the org's queue.
    createLabel: 'Request change',
    ...REQUEST_VERBS,
    href: '/dashboard/plugins?tab=installs',
    createdText: 'Requested — open installs',
    permission: 'plugins:install',
    filesRequest: true,
  },
  'compliance-exemption-request': {
    label: 'Proposed compliance exemption',
    icon: ShieldCheck,
    // Any member may REQUEST one; an admin reviews it (self-approval is blocked
    // server-side), so this button never weakens the org's posture by itself.
    createLabel: 'Request exemption',
    ...REQUEST_VERBS,
    href: '/dashboard/compliance',
    createdText: 'Requested — open compliance',
    permission: 'compliance:read',
    filesRequest: true,
  },
  report: {
    label: 'Report',
    icon: FileText,
    createLabel: 'Create report',
    ...CREATE_VERBS,
    // The created definition's own deep link replaces this once it exists.
    href: REPORTS_STAKEHOLDER_HREF,
    createdText: 'Created — open the report',
    permission: 'reports:write',
  },
  'report-edit': {
    label: 'Proposed report change',
    icon: FileText,
    createLabel: 'Apply change',
    ...APPLY_VERBS,
    // The changed definition's own deep link replaces this once it is applied.
    href: REPORTS_STAKEHOLDER_HREF,
    createdText: 'Applied — open the report',
    permission: 'reports:write',
  },
};

/** The card's wording for an install change this member applies directly. */
const INSTALL_DIRECT_META: ProposalMeta = {
  ...PROPOSAL_META['install-change-request'],
  createLabel: 'Apply change',
  ...APPLY_VERBS,
  createdText: 'Applied — open installs',
  filesRequest: false,
};

/** The two routes an install-change draft can name, as ask-agent emits them. */
const INSTALL_REQUEST_PATH = '/plugins/installs/:id/change-requests';
const INSTALL_DIRECT_PATH = '/plugins/installs/:id';

/**
 * How an install-change draft commits, read off the target the draft names:
 * `request` files into the approval queue (the change needs an approver),
 * `apply` PATCHes the install (it does not, and the queue route would refuse
 * it). Null for any other target — a draft naming a route the browser has no
 * client for is not appliable, rather than sent somewhere it did not name.
 * Either way the route re-decides the gate, so a tampered target can only
 * fail, never skip an approver.
 */
export function installCommitMode(p: Proposal): 'request' | 'apply' | null {
  if (p.kind !== 'install-change-request') return null;
  const c = p.commit;
  if (c?.method === 'POST' && c.path === INSTALL_REQUEST_PATH) return 'request';
  if (c?.method === 'PATCH' && c.path === INSTALL_DIRECT_PATH) return 'apply';
  return null;
}

/** How the card presents this proposal: its kind's entry, or the direct-apply wording for an ungated install change. */
export function proposalMeta(p: Proposal): ProposalMeta {
  return installCommitMode(p) === 'apply' ? INSTALL_DIRECT_META : PROPOSAL_META[p.kind];
}

const DIFF_KINDS = new Set<ProposalKind>([
  'pipeline-edit', 'plugin-edit', 'template-edit', 'org-settings-edit',
  'install-change-request', 'compliance-exemption-request', 'report-edit',
]);

/** True for every kind reviewed as a CURRENT -> PROPOSED diff. */
export function isDiffProposal(p: Proposal): boolean {
  return DIFF_KINDS.has(p.kind);
}

/**
 * The sentence that carries provenance to a human approver.
 *
 * Rule 6 wants `details: { proposedBy: 'ask-agent' }` on the commit's audit
 * event. Two of these kinds file into a queue whose route already has a
 * free-text field that reaches the approver AND the audit row — the install
 * change-request `note` and the exemption `reason` — so the marker travels
 * there, built from the SHARED constant rather than a retyped literal. The
 * other kinds have no such channel; see the module note in `proposal-commit.ts`.
 *
 * It is folded into `proposed` BEFORE the diff is rendered, so the sentence the
 * approver reads is part of what the requester reviewed — a line appended after
 * review would be a field the user never saw.
 */
export const ASK_AGENT_PROVENANCE_NOTE =
  `Drafted by the Ask agent (${ASK_AGENT_PROPOSER}) and filed after review by the requester.`;

/**
 * The exemption route's bound on `reason`. api-core exports it only from the
 * server barrel, which must not reach the client bundle, so it is restated here
 * and typed as api-core's literal: a change to that limit fails the typecheck.
 */
const EXEMPTION_REASON_MAX: (typeof COMPLIANCE_EXEMPTION_LIMITS)['reason'] = 2000;

/**
 * Which free-text field on a kind carries the provenance sentence to approvers,
 * and the most characters its route accepts in that field.
 */
const PROVENANCE_FIELD: Partial<Record<ProposalKind, { field: string; max: number }>> = {
  'install-change-request': { field: 'note', max: INSTALL_CHANGE_NOTE_MAX },
  'compliance-exemption-request': { field: 'reason', max: EXEMPTION_REASON_MAX },
};

const PROVENANCE_SEPARATOR = '\n\n';

/**
 * Fold the provenance sentence into a field the route already delivers to
 * approvers. The drafted text is shortened (ending in "…") when the two would
 * pass the route's limit, so Apply is not refused for the sentence it added;
 * the diff shows the folded value, so what is reviewed is what is filed.
 */
function withProvenance(kind: ProposalKind, proposed: Record<string, unknown> | undefined, changed: string[] | undefined) {
  const spec = PROVENANCE_FIELD[kind];
  if (!spec) return { proposed, changed };
  const { field, max } = spec;
  const existing = typeof proposed?.[field] === 'string' ? String(proposed[field]).trim() : '';
  const room = max - ASK_AGENT_PROVENANCE_NOTE.length - PROVENANCE_SEPARATOR.length;
  const kept = existing.length > room ? `${dropLoneHighSurrogate(existing.slice(0, room - 1)).trimEnd()}…` : existing;
  return {
    proposed: { ...proposed, [field]: kept ? `${kept}${PROVENANCE_SEPARATOR}${ASK_AGENT_PROVENANCE_NOTE}` : ASK_AGENT_PROVENANCE_NOTE },
    changed: changed?.includes(field) ? changed : [...(changed ?? []), field],
  };
}

/** `s` without a trailing half of a surrogate pair (a cut through an emoji). */
function dropLoneHighSurrogate(s: string): string {
  const last = s.charCodeAt(s.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? s.slice(0, -1) : s;
}

/**
 * The two diff sides for a proposal, normalized.
 *
 * `compliance-exemption-request` is the one kind with no `current`: it creates
 * a new queue row rather than editing one, so its `request` body IS the
 * proposal and every field of it is a change from nothing. Normalizing it into
 * the same two-sided shape means one renderer, one payload builder and one
 * staleness rule for every reviewable kind.
 */
export function proposalSides(p: Proposal): { current: Record<string, unknown>; proposed: Record<string, unknown>; changed: string[] } {
  if (p.kind === 'compliance-exemption-request') {
    const req = p.request ?? {};
    const { proposed, changed } = withProvenance(p.kind, req, Object.keys(req));
    return { current: {}, proposed: proposed ?? {}, changed: changed ?? [] };
  }
  // A directly-applied install change has no approver and no note field (the
  // PATCH body is version and policy only): its provenance rides the request
  // header, so neither the note nor the provenance sentence is part of it.
  if (installCommitMode(p) === 'apply') {
    return { current: p.current ?? {}, proposed: p.proposed ?? {}, changed: p.changedFields ?? [] };
  }
  // The install change-request's note travels beside the diff on the wire; it is
  // part of what gets filed, so it is folded in and reviewed like any other field.
  const base = p.kind === 'install-change-request' && typeof p.note === 'string'
    ? { ...p.proposed, note: p.note }
    : p.proposed;
  const { proposed, changed } = withProvenance(p.kind, base, p.changedFields);
  return { current: p.current ?? {}, proposed: proposed ?? {}, changed: changed ?? [] };
}

// -----------------------------------------------------------------------------
// Org settings — the shared allowlist decides, this file only renders it
// -----------------------------------------------------------------------------

/** What an org-settings proposal amounts to once the shared allowlist has spoken. */
export interface OrgSettingsReview {
  /** The changes, no-ops already dropped by `diffOrgSettings`. */
  changes: readonly OrgSettingChange[];
  /** Allowlisted, shape-valid values — re-diffed against a fresh read before committing. */
  proposed: OrgSettingPatch;
  /** The draft's baseline, filtered the same way. */
  current: OrgSettingPatch;
  /** Keys the proposal named that are NOT proposable at all (rule 10: the injection signal). */
  refused: readonly string[];
  /** Allowlisted keys whose value did not match the declared shape. */
  invalid: readonly OrgSettingKey[];
}

/**
 * Run an org-settings proposal through the SHARED allowlist.
 *
 * `pickAllowed` is applied on this side too, not just in the tool: the browser
 * is what actually issues the write, so it enforces the same table rather than
 * trusting that the stream already did. `diffOrgSettings` then drops every
 * no-op, so a setting that already holds the proposed value cannot read as an
 * edit.
 */
export function orgSettingsReview(p: Proposal): OrgSettingsReview {
  const { allowed, refused, invalid } = pickAllowed(p.proposed);
  const current = pickAllowed(p.current).allowed;
  return { changes: diffOrgSettings(current, allowed), proposed: allowed, current, refused, invalid };
}

/** The allowlist's changes, as rows the shared diff view renders. */
function orgSettingsRows(changes: readonly OrgSettingChange[]): DiffRow[] {
  return changes.map((c) => {
    // Defence in depth: the allowlist admits no secret, so this can only fire if
    // one is ever added by mistake — and then it is shown as presence and
    // dropped from the payload rather than typed into a card.
    const redaction = redactionFor(c.spec.field);
    return {
      field: c.spec.key,
      label: c.spec.label,
      from: describeValue(c.from, redaction),
      to: describeValue(c.to, redaction),
      redaction,
      block: false,
    };
  });
}

/**
 * The changes that may actually be sent: everything the shared allowlist
 * produced, minus anything whose value is rendered as presence only.
 *
 * The allowlist admits no secret today, so this is defence in depth — but it is
 * the same rule the entity diff enforces, applied at the one place the
 * org-settings bodies are built, so a credential added to the table by mistake
 * could be reviewed as "set / not set" and still never leave the browser.
 */
export function appliableOrgSettingChanges(changes: readonly OrgSettingChange[]): readonly OrgSettingChange[] {
  return changes.filter((c) => !redactionFor(c.spec.field));
}

/**
 * The reviewable diff — the single source used by BOTH the card and the commit,
 * so what is rendered and what is sent cannot drift.
 */
export function proposalDiff(p: Proposal): ProposalDiff {
  if (p.kind === 'report-edit') return reportEditDiff(p);
  if (p.kind === 'org-settings-edit') {
    const review = orgSettingsReview(p);
    return { rows: orgSettingsRows(review.changes), unchanged: [], refused: [...review.refused, ...review.invalid] };
  }
  const sides = proposalSides(p);
  return computeProposalDiff(sides.current, sides.proposed, sides.changed);
}

/**
 * Every permission the viewer must hold to commit this proposal.
 *
 * The per-kind entry is the floor. A `commit.permission` that arrives on the
 * wire is ADDED to it, never substituted: a tampered stream can then only make
 * the gate stricter, never weaker. `org-settings-edit` has no floor of its own
 * — its fields span three services — so its requirement is the union of
 * `spec.permission` over the changes the shared allowlist produced. The
 * permission comes from the table, never from the stream.
 */
export function requiredPermissions(p: Proposal): Permission[] {
  const out = new Set<Permission>();
  // From api-core's shared table, not a copy here: the ask-agent service reads the
  // same one to tell the caller whether a draft is appliable, and two tables
  // would drift into the dashboard disabling a button the service called fine.
  const base = ASK_PROPOSAL_PERMISSION[p.kind];
  if (base) out.add(base);

  if (p.kind === 'org-settings-edit') {
    for (const c of orgSettingsReview(p).changes) out.add(c.spec.permission);
    // Nothing appliable: keep the action inert behind the strictest gate we know
    // rather than enabled with no requirement at all.
    if (out.size === 0) out.add('org_settings:write');
    return [...out];
  }

  if (p.commit?.permission) out.add(p.commit.permission);
  // Read off the draft itself, not only the stream's commit target: the route
  // refuses a rollup report to anyone without it.
  if (reportDraft(p)?.scope.kind === 'rollup') out.add('reports:rollup');
  // An edit needs what the update route checks for the body Apply sends (a rollup
  // scope sent, new recipients on an auto-sending report), from the shared rule.
  const edit = reportEditSides(p);
  if (edit) {
    for (const perm of reportEditPermissions(edit.current, edit.proposed, Object.keys(edit.patch))) out.add(perm);
  }
  return [...out];
}

/**
 * Whether a draft carries what its commit API requires (gates the button).
 * For a diff proposal that includes having something appliable left after the
 * refusals: a proposal whose every field was refused must not offer an Apply.
 */
export function proposalReady(p: Proposal): boolean {
  if (p.error) return false;
  switch (p.kind) {
    case 'pipeline':
      // The organization is the org's pipeline identity, set by the server.
      // Apply commits straight to create: a draft the create Check refused can
      // only fail there, so its Apply is not offered (the card says why).
      return !!p.props?.project && p.validation?.valid !== false;
    case 'plugin':
      return !!(p.config && p.dockerfile);
    case 'template': {
      // The same two fields `commitCreate` requires — an enabled Create that
      // could only be refused as incomplete is a broken button.
      const t = p.template as { name?: string; props?: unknown } | undefined;
      return !!(t?.name && t.props);
    }
    case 'report':
      return reportDraft(p) !== null;
    default: {
      const diff = proposalDiff(p);
      if (!diff.rows.some((r) => !r.redaction)) return false;
      if (p.kind === 'compliance-exemption-request') {
        const q = p.request ?? {};
        return !!(q.ruleId && q.entityType && q.entityId && q.reason);
      }
      if (p.kind === 'install-change-request' && installCommitMode(p) === null) return false;
      // Everything the patch would send must be a change the draft declared.
      if (p.kind === 'report-edit' && diff.refused.length > 0) return false;
      // org-settings needs no extra check: a row exists only for a change the
      // shared allowlist produced, and every spec names a surface this app serves.
      return !!p.id;
    }
  }
}

// -----------------------------------------------------------------------------
// Report — the shared catalog decides, this file only reads the draft through it
// -----------------------------------------------------------------------------

const isString = (v: unknown): v is string => typeof v === 'string';

/**
 * A report proposal's draft, re-read by the shared report catalog — or null
 * when the request it builds is one the create route would refuse. The browser
 * issues the write, so it checks the draft itself rather than trusting the
 * stream; keys the draft type does not define (an `autoSend`, an `aiProvider`)
 * are dropped, so they have no way into the request.
 */
export function reportDraft(p: Proposal): ReportDefinitionDraft | null {
  return p.kind === 'report' ? readReportDefinitionDraft(p.draft) : null;
}

/** Shown in place of a recipient whose name is missing or looks like an address. */
const UNNAMED_RECIPIENT = 'Unnamed recipient';

/**
 * Display names for the draft's recipients, in the draft's order. The card
 * never shows an email address: a name that holds an `@` is replaced, so a
 * stream that put one there cannot print it.
 */
export function reportRecipientNames(p: Proposal, recipientIds: readonly string[]): string[] {
  const byId = new Map<string, string>();
  for (const r of p.recipients ?? []) {
    if (r && isString(r.id) && isString(r.name)) byId.set(r.id, r.name.trim());
  }
  return recipientIds.map((id) => {
    const name = byId.get(id);
    return name && !name.includes('@') ? name : UNNAMED_RECIPIENT;
  });
}

// -----------------------------------------------------------------------------
// Report change — both sides read through the catalog, the patch is the commit
// -----------------------------------------------------------------------------

/** A report-edit draft's two sides, re-read by the catalog, and the patch Apply sends. */
export interface ReportEditSides {
  current: ReportEditState;
  proposed: ReportEditState;
  /** `buildReportDefinitionPatch(current, proposed)`: only the changed fields. */
  patch: ReportDefinitionPatchRequest;
}

/**
 * A `report-edit` proposal's sides read by the shared catalog, or null when
 * either is one the update route would refuse. Keys the edit state does not
 * define (an `aiProvider`, an `ownerId`) are dropped, and `autoSend` is never
 * part of the patch, so a stream cannot slip them into the write.
 */
export function reportEditSides(p: Proposal): ReportEditSides | null {
  if (p.kind !== 'report-edit') return null;
  const current = readReportEditState(p.current);
  const proposed = readReportEditState(p.proposed);
  if (!current || !proposed) return null;
  return { current, proposed, patch: buildReportDefinitionPatch(current, proposed) };
}

/** Each editable field's row heading, in the order the card lists them. */
const REPORT_EDIT_LABELS: Record<keyof ReportDefinitionPatchRequest, string> = {
  name: 'Name',
  template: 'Template',
  cadence: 'Cadence',
  sections: 'Sections',
  scope: 'Covers',
  recipients: 'Recipients',
  timezone: 'Timezone',
  weekStart: 'Week starts',
  isActive: 'Status',
};

/** A list field's value: one item per line, so the row reads as a line diff. */
const lines = (items: readonly string[], empty: string): string => (items.length > 0 ? items.join('\n') : empty);

/** How one side's value of `field` reads on the card: catalog labels and display names, never ids. */
function reportEditValue(p: Proposal, s: ReportEditState, field: keyof ReportDefinitionPatchRequest, locked: ReadonlySet<string>): string {
  switch (field) {
    case 'name': return s.name;
    case 'template': return REPORT_TEMPLATES[s.template].label;
    case 'cadence': return REPORT_CADENCE_LABELS[s.cadence];
    case 'sections':
      return lines(s.sections.map((id) => `${REPORT_SECTIONS[id].label}${locked.has(id) && REPORT_SECTIONS[id].requiresFeature ? ' (locked on your plan)' : ''}`), 'None');
    case 'scope': {
      const projects = s.scope.projects ?? [];
      return projects.length > 0 ? `${REPORT_SCOPE_KIND_LABELS[s.scope.kind]}: ${projects.join(', ')}` : REPORT_SCOPE_KIND_LABELS[s.scope.kind];
    }
    case 'recipients': return lines(reportEditRecipientNames(p, s.recipients), 'None');
    case 'timezone': return s.timezone;
    case 'weekStart': return WEEK_START_LABELS[s.weekStart];
    case 'isActive': return s.isActive ? 'Active' : 'Paused';
  }
}

/** Display names for recipient ids, from the draft's `recipientNames`; never an address. */
function reportEditRecipientNames(p: Proposal, ids: readonly string[]): string[] {
  const names = p.recipientNames ?? {};
  return ids.map((id) => {
    const raw = Object.hasOwn(names, id) ? names[id] : undefined;
    const name = isString(raw) ? raw.trim() : '';
    return name && !name.includes('@') ? name : UNNAMED_RECIPIENT;
  });
}

/**
 * The report-edit diff: one row per field the patch sends, in the catalog's
 * order, valued through the catalog. A field the patch would send that the draft
 * did not declare in `changedFields` is listed in `refused` (the injection
 * signal) and makes the draft unappliable: Apply sends the patch whole, so it is
 * refused rather than trimmed. Unreadable sides give no rows.
 */
function reportEditDiff(p: Proposal): ProposalDiff {
  const sides = reportEditSides(p);
  if (!sides) return { rows: [], unchanged: [], refused: [] };
  const declared = new Set(p.changedFields ?? []);
  const locked = new Set(p.lockedSections ?? []);
  const fields = (Object.keys(REPORT_EDIT_LABELS) as Array<keyof ReportDefinitionPatchRequest>)
    .filter((f) => Object.hasOwn(sides.patch, f));
  const rows: DiffRow[] = fields.map((field) => {
    const from = reportEditValue(p, sides.current, field, new Set());
    const to = reportEditValue(p, sides.proposed, field, locked);
    return { field, label: REPORT_EDIT_LABELS[field], from, to, redaction: null, block: field === 'sections' || field === 'recipients' };
  });
  return {
    rows,
    unchanged: [...declared].filter((f) => !Object.hasOwn(sides.patch, f)),
    refused: fields.filter((f) => !declared.has(f)),
  };
}
