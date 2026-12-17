// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Committing a proposal — the confirm half of propose/confirm.
 *
 * Every path here calls the SAME API the dashboard's own button calls, through
 * the user's own session and permissions; the agent never writes. Four rules
 * this module enforces:
 *
 *  - **The approved diff is the applied diff (rule 7).** An edit proposal
 *    carries `baseUpdatedAt` — the `updatedAt` of the read it was drafted
 *    against — and the update is sent with it as `expectedUpdatedAt`, so the
 *    SERVER refuses (412) a write to an entity that changed in any way since
 *    the draft: there is no window between a check here and the write. The
 *    live state is still re-read first and compared with the snapshot the diff
 *    was rendered from, so a moved REVIEWED field is named before anything is
 *    sent. Either way a move is a refusal ({@link StaleDraftError}), not a
 *    clobber.
 *  - **Send only the reviewed fields (rule 3).** The payload is a projection of
 *    the rendered rows (`commitPayload`), so a field the model added but the
 *    panel did not render has no way into the request. Org settings get the
 *    same property from the shared allowlist: the per-surface bodies are built
 *    here with `orgSettingRequests(...)` from the changes that were RENDERED,
 *    not taken from the `requests` the stream also carries — a body that
 *    arrived over the wire would be one the user reviewed only by proxy.
 *  - **Never send a secret (rule 4).** A redacted row is rendered as presence
 *    and excluded from the payload, so a credential cannot be committed here at
 *    all — the Settings page is where those are typed.
 *  - **Remediation files a request (Phase 4).** Where the platform already has
 *    an approval queue — install change-requests, compliance exemptions — the
 *    commit enqueues into it rather than writing, so the decision stays with an
 *    approver who was not in the conversation. An install change this member
 *    needs no approver for is refused by that queue, so its draft names the
 *    install's PATCH and the commit applies it there — the commit always goes
 *    to the target the draft names.
 *
 * PROVENANCE (rule 6). Every commit made here is marked as an agent draft that
 * a person applied, by one of two channels.
 *
 * The queue kinds ALSO carry it in the free-text field their route already
 * delivers to the approver (`note` / `reason`), folded in before the diff is
 * rendered so the reviewed text is the filed text — that sentence is for the
 * human who decides. A directly-applied install change has no approver and no
 * such field, so it has the header alone.
 *
 * Every kind — the creates, the edits, org settings and the queue kinds — sends
 * the `X-PB-Proposed-By` HEADER together with `X-PB-Proposal-Token`, the token
 * ask-agent signed beside the draft, as `{ proposalToken }` on the api call.
 * The receiving route verifies the token (this user, this org, this kind's
 * route and entity, within the draft's lifetime) and only then folds
 * `proposedBy` and the draft's id into its OWN audit details. So the audit event
 * stays the handler's, and what this browser adds to it is proven, not claimed.
 * A draft without a token is refused here before anything is read
 * (`proposalProvenance`); one the server refuses is a
 * {@link ProposalProvenanceError}, which no retry fixes.
 *
 * A HEADER, not a body field, for the reason the earlier gap existed at all: a
 * `proposedBy` in the body would be a new key on six domain schemas, several of
 * which feed `Object.keys(body)` straight into a column list and an audit
 * `fields` array, and two of which are `.strict()` and would 400 on it.
 * Transport metadata belongs on the transport — the same place
 * `X-Step-Up-Token` rides.
 */

import { orgSettingRequests, type OrgSettingSurface } from '@pipeline-builder/api-core/ask-proposals';
import { buildReportDefinitionPatch, buildReportDefinitionRequest, readReportEditState } from '@pipeline-builder/api-core/report-catalog';
import api from '@/lib/api';
import { isConcurrencyConflict } from '@/lib/api/concurrency';
import { ApiError } from '@/lib/api/errors';
import type { ProposedByOptions } from '@/lib/api/util';
import { invalidate } from '@/lib/api-cache';
import { REPORTS_STAKEHOLDER_HREF, reportDefinitionHref, reportIdParam } from '@/lib/report-links';
import type { BuilderProps } from '@/types';
import { commitPayload, staleFields } from './proposal-diff';
import type { Proposal } from './proposal';
import {
  appliableOrgSettingChanges, installCommitMode, orgSettingsReview, proposalDiff, proposalSides, reportDraft, reportEditSides,
} from './proposal';
import { applyOrgSettingRequests, readOrgSettings } from './org-settings-client';
import { proposalProvenance } from './proposal-provenance';

/**
 * The live state moved after the draft was rendered, so the diff the user
 * approved is not the diff that would be applied. Nothing was written.
 */
export class StaleDraftError extends Error {
  constructor(public readonly fields: string[], message?: string) {
    super(message ?? (
      `This changed after the draft was reviewed (${fields.join(', ')}), so nothing was applied. `
      + 'Ask again to draft against the current state.'
    ));
    this.name = 'StaleDraftError';
  }
}

/**
 * An org-settings proposal landed on SOME of its surfaces and failed on the
 * rest. `applied` names the surfaces that landed, so a retry can skip them —
 * they now hold the proposed value, and re-checking them against the reviewed
 * "from" value would refuse the retry as stale.
 */
export class PartialApplyError extends Error {
  constructor(public readonly applied: OrgSettingSurface[], message: string) {
    super(message);
    this.name = 'PartialApplyError';
  }
}

/** What a commit produced that the card shows afterwards. */
export interface CommitOutcome {
  /** Where the created entity opens, when it has a page of its own (a report's deep link). */
  href?: string;
}

/** Options for {@link commitProposal}. */
export interface CommitOptions {
  /**
   * The signed token ask-agent issued with the draft. Required in the type so
   * no caller forgets it; a draft that arrived without one is passed as
   * `undefined` and refused, unverified, before anything is read or written.
   */
  proposalToken: string | undefined;
  /** Org-settings surfaces an earlier partial apply already wrote: not re-checked, not re-sent. */
  skipSurfaces?: readonly string[];
}

/** The server's 412 for an edit whose base read is no longer current. */
const CHANGED_SINCE_DRAFTED_MESSAGE =
  'This changed since the proposal was drafted, so nothing was applied. Ask again to regenerate the proposal against the current state.';

/**
 * The update body for an edit kind: the reviewed payload, plus the draft's
 * concurrency token when it has one (never a reviewed field — it is how the
 * server proves the reviewed baseline is still the live one).
 */
function withBaseToken(p: Proposal, payload: Row): Row {
  return typeof p.baseUpdatedAt === 'string' ? { ...payload, expectedUpdatedAt: p.baseUpdatedAt } : payload;
}

/** A draft that cannot be committed at all (missing id, unknown route, …). */
function incomplete(what: string): Error {
  return new Error(`Draft is incomplete (${what}).`);
}

// Rule 6's provenance (`by`, the draft's signed token) is on every write this
// module makes: there is no path through `commitProposal` that is not an agent
// draft the user reviewed and applied. The two QUEUE kinds also put a sentence
// in the `note` / `reason` the approver reads (see the module note above).

type Row = Record<string, unknown>;

/** Cast a reviewed payload to a route's body type at the one place they meet. */
function body<T>(payload: Row): T {
  return payload as unknown as T;
}

/**
 * The live state, keyed by the SAME field names the diff was rendered against.
 * `null` means nothing is being overwritten — a remediation request creates a
 * new queue row, so there is no prior state to go stale.
 */
async function readLiveState(p: Proposal, id: string): Promise<Row | null> {
  // An edit whose entity reads back as nothing is refused: skipping the
  // re-read would send the write with half of rule 7 silently switched off.
  const found = (row: unknown): Row => {
    if (!row || typeof row !== 'object') throw new Error('That no longer exists, so nothing was applied.');
    return row as Row;
  };
  switch (p.kind) {
    case 'pipeline-edit':
      return found((await api.getPipelineById(id)).data?.pipeline);
    case 'plugin-edit':
      return found((await api.getPluginById(id)).data?.plugin);
    case 'template-edit':
      return found((await api.getPipelineTemplate(id)).data?.template);
    case 'install-change-request': {
      const installs = (await api.listPluginInstalls()).data?.installs ?? [];
      const live = installs.find((i) => i.id === id);
      if (!live) throw new Error(`That install no longer exists, so nothing was ${installCommitMode(p) === 'apply' ? 'applied' : 'requested'}.`);
      // Normalized into the field names the change-request body uses, which are
      // the names the diff compared — `pinnedVersion` is the install's baseline.
      return { version: live.pinnedVersion, versionPolicy: live.versionPolicy };
    }
    default:
      return null;
  }
}

/**
 * Apply an org-settings proposal.
 *
 * The change set is re-derived from a FRESH read and compared with the one the
 * user approved (rule 7): these records carry no version column, so a setting
 * that moved under the proposal — including one that now already holds the
 * proposed value — invalidates the review. `orgSettingRequests` then builds one
 * request per surface FROM THOSE CHANGES, which is rule 3: a field that was not
 * a reviewed change has no route into a body.
 *
 * The three surfaces are three services with no transaction between them, so a
 * partial apply is reported as a partial apply ({@link PartialApplyError}),
 * never as success. `skip` is what an earlier partial apply already wrote.
 */
async function commitOrgSettings(p: Proposal, by: ProposedByOptions, skip: readonly string[] = []): Promise<void> {
  const skipped = new Set(skip);
  const changes = appliableOrgSettingChanges(orgSettingsReview(p).changes).filter((c) => !skipped.has(c.spec.surface));
  if (changes.length === 0) throw incomplete('nothing in this draft can be applied');

  const live = await readOrgSettings(changes.map((c) => c.spec.key));
  const moved = changes.filter((c) => live[c.spec.key] !== c.from).map((c) => c.spec.label);
  if (moved.length > 0) throw new StaleDraftError(moved);

  let result: Awaited<ReturnType<typeof applyOrgSettingRequests>>;
  try {
    result = await applyOrgSettingRequests(orgSettingRequests(changes), by);
  } finally {
    // Some surface may have landed before a refusal ended the apply.
    invalidate.organizations();
  }
  const { applied, failed } = result;
  if (failed.length > 0) {
    const message = `${applied.length > 0 ? `Applied ${applied.length} of ${applied.length + failed.length} settings groups. ` : ''}`
      + `Not applied: ${failed.map((f) => `${f.label} (${f.message})`).join('; ')}.`;
    throw new PartialApplyError(applied, message);
  }
}

/** Apply (or file) the reviewed payload for a non-org-settings kind. */
async function applyPayload(p: Proposal, id: string, payload: Row, by: ProposedByOptions): Promise<void> {
  // The payload's keys are constrained by the proposal allowlist and by the
  // rendered rows, not by these signatures, so each call site is where a
  // dynamic object meets a per-route body type.
  switch (p.kind) {
    case 'pipeline-edit':
      await api.updatePipeline(id, body<Parameters<typeof api.updatePipeline>[1]>(withBaseToken(p, payload)), by);
      invalidate.pipelines();
      return;
    case 'plugin-edit':
      await api.updatePlugin(id, body<Parameters<typeof api.updatePlugin>[1]>(withBaseToken(p, payload)), by);
      invalidate.plugins();
      return;
    case 'template-edit':
      await api.updatePipelineTemplate(id, body<Parameters<typeof api.updatePipelineTemplate>[1]>(withBaseToken(p, payload)), by);
      return;
    // These two FILE A REQUEST that a different person decides, under a
    // different permission (`plugin_installs:manage`, `compliance:write`). They
    // carry the proposer for the same reason the edits do, and with more cause:
    // the approver is the one reader who cannot otherwise tell that an
    // assistant drafted what they are being asked to approve.
    // An install change this member needs no approver for is the exception:
    // the queue refuses it, so the draft names the install's PATCH instead,
    // and the commit goes to the target the draft names.
    case 'install-change-request': {
      const mode = installCommitMode(p);
      if (mode === 'apply') {
        await api.updatePluginInstall(id, body<Parameters<typeof api.updatePluginInstall>[1]>(payload), by);
      } else if (mode === 'request') {
        await api.requestInstallChange(id, body<Parameters<typeof api.requestInstallChange>[1]>(payload), by);
      } else {
        throw incomplete('unknown commit target');
      }
      invalidate.plugins();
      return;
    }
    case 'compliance-exemption-request':
      await api.createExemption(body<Parameters<typeof api.createExemption>[0]>(payload), by);
      return;
    default:
      throw incomplete('unknown proposal kind');
  }
}

/** The stored definition, or undefined when it is gone (the service's 404). */
async function readReportDefinition(id: string): Promise<unknown> {
  try {
    return (await api.getReportDefinition(id)).data?.definition;
  } catch (err) {
    if (err instanceof ApiError && err.statusCode === 404) return undefined;
    throw err;
  }
}

/**
 * Apply a report change.
 *
 * Both sides are re-read through the shared catalog, and the body is
 * `buildReportDefinitionPatch(current, proposed)` — only the changed fields, the
 * very keys the card rendered as rows — plus the draft's `baseUpdatedAt` as
 * `expectedUpdatedAt`, so a definition changed since the draft is a 412 and
 * nothing is written. A patch field the draft did not declare refuses the whole
 * apply: the reviewed rows must be all of the write.
 *
 * The report is re-read first and compared field by field, in the catalog's own
 * terms, so a moved REVIEWED field is named before anything is sent.
 */
async function commitReportEdit(p: Proposal, by: ProposedByOptions): Promise<CommitOutcome> {
  const sides = reportEditSides(p);
  if (!sides) throw incomplete('the draft does not match the report catalog');
  const diff = proposalDiff(p);
  if (diff.refused.length > 0) throw incomplete(`undeclared changes: ${diff.refused.join(', ')}`);
  if (diff.rows.length === 0) throw incomplete('nothing in this draft can be applied');
  if (!p.id) throw incomplete('missing id');
  const id = p.id;

  const live = readReportEditState(await readReportDefinition(id));
  if (!live) throw new Error('That report no longer exists, so nothing was applied.');
  const moved = Object.keys(buildReportDefinitionPatch(live, sides.current));
  const movedRows = diff.rows.filter((r) => moved.includes(r.field)).map((r) => r.label ?? r.field);
  if (movedRows.length > 0) throw new StaleDraftError(movedRows);

  const token = typeof p.baseUpdatedAt === 'string' ? { expectedUpdatedAt: p.baseUpdatedAt } : {};
  let res: Awaited<ReturnType<typeof api.updateReportDefinition>>;
  try {
    res = await api.updateReportDefinition(id, { ...sides.patch, ...token }, by);
  } catch (err) {
    if (isConcurrencyConflict(err)) throw new StaleDraftError([], CHANGED_SINCE_DRAFTED_MESSAGE);
    throw err;
  }
  if (!res.success) throw new Error('Could not apply the change to the report.');
  invalidate.reportDefinitions();
  // The link is built only from a UUID: anything else opens the report list.
  const linkId = reportIdParam(id);
  return { href: linkId ? reportDefinitionHref(linkId) : REPORTS_STAKEHOLDER_HREF };
}

/** Create kinds: the drafted document, committed through the normal create route. Null when `p` is not one. */
async function commitCreate(p: Proposal, by: ProposedByOptions): Promise<CommitOutcome | null> {
  if (p.kind === 'pipeline') {
    // The drafted `props` is a full BuilderProps; wrap it in the create envelope
    // exactly like the normal create flow. Its organization (when the draft has
    // one) is the org's pipeline identity the server set; absent, the server sets it.
    const bp = p.props as BuilderProps | undefined;
    if (!bp?.project) throw incomplete('missing project');
    await api.createPipeline({
      project: bp.project,
      ...(bp.organization ? { organization: bp.organization } : {}),
      pipelineName: bp.pipelineName,
      description: p.description,
      props: bp,
      visibility: 'private',
    }, by);
    // Every cached pipeline list (the Pipelines page, palette, home) is stale now.
    invalidate.pipelines();
    return {};
  }

  if (p.kind === 'plugin') {
    if (!p.config || !p.dockerfile) throw incomplete('missing config or Dockerfile');
    await api.deployGeneratedPlugin({
      ...(p.config as Parameters<typeof api.deployGeneratedPlugin>[0]),
      dockerfile: p.dockerfile,
      visibility: 'private',
    }, by);
    return {};
  }

  if (p.kind === 'template') {
    const tmpl = p.template as Parameters<typeof api.createPipelineTemplate>[0] | undefined;
    if (!tmpl?.name || !tmpl.props) throw incomplete('missing name/props');
    await api.createPipelineTemplate(tmpl, by);
    return {};
  }

  if (p.kind === 'report') {
    // Re-read against the shared catalog, and sent as EXACTLY the request the
    // catalog builds from it — autoSend off and no AI provider, by type. No
    // body from the stream is ever forwarded.
    const draft = reportDraft(p);
    if (!draft) throw incomplete('the draft does not match the report catalog');
    const res = await api.createReportDefinition(buildReportDefinitionRequest(draft), by);
    if (!res.success) throw new Error('Could not create the report.');
    invalidate.reportDefinitions();
    // The link is built only from the id the server returned, and only from a UUID.
    const id = reportIdParam(res.data?.definition?.id);
    return { href: id ? reportDefinitionHref(id) : REPORTS_STAKEHOLDER_HREF };
  }

  return null;
}

/**
 * Commit a proposal. The caller has already re-checked the kind's permissions —
 * a refused proposal must never look like a failed draft.
 */
export async function commitProposal(p: Proposal, opts: CommitOptions): Promise<CommitOutcome> {
  // First, before any read: a draft that cannot prove it is one is not sent.
  const by = proposalProvenance(opts.proposalToken);
  const created = await commitCreate(p, by);
  if (created) return created;

  if (p.kind === 'org-settings-edit') {
    await commitOrgSettings(p, by, opts.skipSurfaces);
    return {};
  }

  if (p.kind === 'report-edit') return commitReportEdit(p, by);

  const diff = proposalDiff(p);
  const payload = commitPayload(proposalSides(p).proposed, diff.rows);
  if (Object.keys(payload).length === 0) throw incomplete('nothing in this draft can be applied');
  // Every kind past this point but the exemption writes to (or files against) `:id`.
  if (p.kind !== 'compliance-exemption-request' && !p.id) throw incomplete('missing id');
  const id = p.id ?? '';

  const live = await readLiveState(p, id);
  if (live) {
    const moved = staleFields(p.current, live, diff.rows);
    if (moved.length > 0) throw new StaleDraftError(moved);
  }

  try {
    await applyPayload(p, id, payload, by);
  } catch (err) {
    // The server's half of rule 7: the entity moved after the draft (even in a
    // field the diff does not show), so the write was refused and nothing landed.
    if (isConcurrencyConflict(err)) throw new StaleDraftError([], CHANGED_SINCE_DRAFTED_MESSAGE);
    throw err;
  }
  return {};
}
