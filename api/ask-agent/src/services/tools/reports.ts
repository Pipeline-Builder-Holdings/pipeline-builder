// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Stakeholder reports: draft a new one (`propose_report`), draft a change to one
 * (`propose_report_edit`), find the ones the org has, with their recent runs
 * (`list_reports`), and say what one run reported (`explain_report_run`).
 *
 * `propose_report` returns a draft definition card; Apply sends api-core's
 * `buildReportDefinitionRequest(draft)` to `POST /reports/stakeholder/definitions`
 * in the user's own session, validated there by the same shared schema.
 *
 * `propose_report_edit` returns both sides of an edit (api-core's
 * `ReportEditState`); Apply sends `buildReportDefinitionPatch(current, proposed)`
 * (only the changed fields) with `expectedUpdatedAt` to
 * `PUT /reports/stakeholder/definitions/:id`, so a report that changed since the
 * draft is refused (412), never overwritten. It pauses a report, and resumes one
 * a person paused; a report the platform paused (the plan lapsed, the owner left
 * or lost a permission) is resumed by fixing that cause, so it declines those.
 *
 * What neither tool ever does, because each one sends email, publishes, spends,
 * or is someone else's decision: add a recipient address (that mails a
 * confirmation), run, publish or share a report, turn on auto-send or the AI
 * summary, change who owns a report, delete one, or touch the org's report
 * policy. The cards link to the Reports page for those.
 *
 * `list_reports` points people one click from a PDF: it links a run's review
 * screen, where the PDF and Share link buttons are. It never renders a PDF
 * (`GET /runs/:id/pdf` starts a Chromium render) and never mints a share link.
 *
 * `explain_report_run` says what one run reported, section by section: the
 * newest published run no newer PUBLISHED version replaced (a regenerated version
 * still awaiting review does not displace what recipients got; it is named),
 * unless a run is named (by id or period label, and it must be one of that
 * report's runs). It reads the run's
 * DIGEST (`GET /runs/:id/digest`): section ids, states, numbers and note codes,
 * never the run itself, so no pipeline name, note prose, failure text, lead
 * notes or AI draft reaches it. The wording is Ask's own, from closed tables:
 * a change it could not compare is "not comparable", never "no change"; a locked
 * section was locked when the run was made; a small or insufficient sample is
 * the composer's verdict at the time (its note codes), not a threshold re-applied.
 *
 * Reads (R1, R4): at most three GETs a call, in parallel where independent,
 * each side-effect reviewed — `/reports/stakeholder/definitions`,
 * `/reports/stakeholder/recipients`, `/reports/stakeholder/definitions/:id/runs`,
 * `/reports/stakeholder/runs/:id/digest` (all `reports:read`, no write, no audit
 * row) and the pipeline list (`pipelines:read`). Ask's on-behalf marker keeps
 * them off the apiCalls meter.
 *
 * Shaping (R3, R6): nothing of a recipient but its id and display name (an
 * address in a display name is masked); no lead notes, AI draft text, share
 * tokens, section values, build error text or AI provider; an owner is "you" or
 * "another member". Report names go through `asUntrusted`, except the two sides
 * of an edit, which are the values Apply commits and so are carried as stored.
 * Rows naming another org are dropped (R5); the reporting routes pin the token's
 * org anyway.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import {
  buildReportDefinitionPatch,
  FEATURE_METADATA,
  isValidTimezone,
  lockedReportSections,
  readReportEditState,
  REPORT_CADENCE_LABELS,
  REPORT_CADENCES,
  REPORT_DEFINITION_LIMITS,
  REPORT_PAUSE_REASON_LABELS,
  REPORT_RECIPIENT_BLOCK_LABELS,
  REPORT_RUN_STATUS_LABELS,
  REPORT_SCOPE_KIND_LABELS,
  REPORT_SCOPE_KINDS,
  REPORT_SECTION_IDS,
  REPORT_SECTIONS,
  REPORT_TEMPLATE_IDS,
  REPORT_TEMPLATES,
  reportDefinitionPatch,
  WEEK_STARTS,
} from '@pipeline-builder/api-core';
import type { FeatureFlag, ReportDefinitionDraft, ReportEditField, ReportEditState, ReportPauseReason, ReportSectionId } from '@pipeline-builder/api-core';
import type { AskToolName } from '@pipeline-builder/api-core/ai-catalog';
import { z } from 'zod';

import type { CommitTarget, DeclinedProposal, ProposalKind, ReportEditProposal, ReportProposal } from '../proposals.js';
import { ASK_PROVENANCE, commitTargetFor, declined } from '../proposals.js';
import { ResourceId } from '../tool-deps.js';
import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, listPage, schemaProblems, settleRead, unwrap } from '../tool-helpers.js';
import type { Unavailable } from '../tool-helpers.js';
import { CAP, LINK, MAX_ROWS, noAddress, ownerOf, unavailableText } from './shapes.js';

const DEFINITIONS = '/reports/stakeholder/definitions';
const RECIPIENTS = '/reports/stakeholder/recipients';
const runsOf = (definitionId: string) => `${DEFINITIONS}/${encodeURIComponent(definitionId)}/runs`;
const digestOf = (runId: string) => `/reports/stakeholder/runs/${encodeURIComponent(runId)}/digest`;

/** How many reports `list_reports` lists. */
const MAX_REPORTS = 50;
/** How many of one report's runs `list_reports` lists. */
const MAX_RUNS = 12;
/** How many pipelines are read to resolve a projects scope (the route's page cap is higher). */
const PIPELINE_READ = 500;

/** The create route; a rollup draft adds `reports:rollup` to the kind's `reports:write`. */
const commitFor = (rollup: boolean): CommitTarget => commitTargetFor('report', 'POST', rollup ? 'reports:rollup' : 'reports:write');

/**
 * The update route. Its one `permission` is the floor; what a given edit needs on
 * top (a rollup scope, new recipients on an auto-sending report) is
 * `reportEditPermissions` of the draft's own sides, which the appliability check
 * and the dashboard both read.
 */
const EDIT_COMMIT: CommitTarget = commitTargetFor('report-edit', 'PUT', 'reports:write');

/** What the edit card says it leaves alone, and how Apply guards the write. */
const EDIT_DESCRIPTION = 'Only the changed fields are sent, and Apply is refused if the report changed since this draft. '
  + 'Auto-send, the AI summary, the owner and the recipient list\'s addresses are unchanged: Ask never changes them.';

/** What the card shows for a recipient id that is on the report but no longer on the org's list. */
const GONE_RECIPIENT = 'No longer on the recipient list';

/** What the card says about delivery, and what the draft never turns on. */
const DRAFT_DESCRIPTION = 'Auto-send is off: the report lead reviews each run before it is sent. '
  + 'The AI summary is off; it can be turned on later on the Reports page, where it uses your organization\'s own saved key. '
  + 'When published: emailed to the recipients, shown in-app to report readers, and posted to your organization\'s enabled Slack/Teams alert destinations.';

/** How a PDF or a shared copy is had (the tool makes neither). */
const PDF_HINT = 'To get a PDF: open the run (its link) and choose PDF. A copy for someone outside the organization is made from that same screen with '
  + 'Share link, and only when the organization allows external sharing. Ask does not make PDFs or share links.';

/** A label from a closed table, or null for a value outside it. */
function labelOf<T extends string>(table: Readonly<Record<T, string>>, value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(table, value) ? table[value as T] : null;
}

const TEMPLATE_LABELS = Object.fromEntries(REPORT_TEMPLATE_IDS.map((t) => [t, REPORT_TEMPLATES[t].label])) as Record<string, string>;

/**
 * The key two names are compared by (a duplicate, a name the user typed): Unicode
 * compatibility forms folded (full-width letters), whitespace runs collapsed, and
 * case folded in full (upper then lower, so "ß" and "ss" meet).
 */
const fold = (s: unknown): string => (typeof s === 'string' ? s.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase().toLowerCase() : '');
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Why a recipient cannot receive a report, or null when the route calls it deliverable (anything else is refused). */
const recipientBlock = (r: Record<string, unknown>): string | null =>
  (r.deliverable === true ? null : labelOf(REPORT_RECIPIENT_BLOCK_LABELS, r.blockedReason) ?? 'not deliverable');

/** A recipient's display name for a card, never an address. */
const recipientName = (r: Record<string, unknown>): string =>
  (typeof r.displayName === 'string' && r.displayName.trim() ? asUntrusted(noAddress(r.displayName.trim()), CAP.name)! : 'Unnamed recipient');

/** How a name the user gave is shown in a refusal: no address, capped. */
const shownAs = (field: string, asked: string): string => `${field}: "${noAddress(asked).slice(0, CAP.name)}"`;

/** The rows `asked` names: by id first, else by display name or address (folded). */
function recipientsNamed(rows: ReadonlyArray<Record<string, unknown>>, asked: string): Array<Record<string, unknown>> {
  const byId = rows.filter((r) => r.id === asked);
  if (byId.length) return byId;
  const key = fold(asked);
  return rows.filter((r) => fold(r.displayName) === key || fold(r.email) === key);
}

/**
 * The one org recipient `asked` names, if they can receive a report — or the
 * refusal for the card's error. Shared by a new report's recipients and an edit's
 * additions: both must be on the org's list and deliverable.
 */
function deliverableRecipient(rows: ReadonlyArray<Record<string, unknown>>, asked: string): { row: Record<string, unknown> } | { refused: string } {
  const found = recipientsNamed(rows, asked);
  const shown = shownAs('recipients', asked);
  if (found.length === 0) return { refused: `${shown} (not one of your organization's report recipients)` };
  if (found.length > 1) return { refused: `${shown} (matches more than one recipient)` };
  const block = recipientBlock(found[0]!);
  return block ? { refused: `${shown} (${block})` } : { row: found[0]! };
}

/** Pipelines as `pipeline.get` lists them, with whether the page was cut. */
type PipelineRead = { rows: Array<Record<string, unknown>>; hasMore: boolean };

/**
 * The projects `names` resolve to: each a pipeline (mapped to its project) or a
 * project of the caller's own org, once each, in order — with a refusal per name
 * that resolves to none or to more than one project.
 */
function resolveProjects(read: PipelineRead, names: readonly string[], own: (r: Record<string, unknown>) => boolean): { projects: string[]; refused: string[] } {
  // The list also carries the parent's public pipelines and the platform's
  // samples; a report covers this org's own projects only.
  const rows = read.rows.filter(own);
  const projects: string[] = [];
  const refused: string[] = [];
  for (const asked of names) {
    const key = fold(asked);
    const found = new Set(rows
      .filter((p) => typeof p.project === 'string' && p.project && (fold(p.pipelineName) === key || fold(p.project) === key))
      .map((p) => String(p.project)));
    const shown = shownAs('scope', asked);
    if (found.size === 0) {
      const where = read.hasMore ? ` in the first ${PIPELINE_READ} pipelines read` : '';
      refused.push(`${shown} (no pipeline or project of your organization by that name${where})`);
    } else if (found.size > 1) {
      refused.push(`${shown} (matches pipelines in more than one project; name the project)`);
    } else {
      const project = [...found][0]!;
      if (!projects.includes(project)) projects.push(project);
    }
  }
  return { projects, refused };
}

/** The card's error for refused recipient and scope names: why for each kind, then the names. */
function refusalText(refused: readonly string[]): string {
  const why: string[] = [];
  if (refused.some((f) => f.startsWith('recipients:'))) {
    why.push('Some named recipients cannot receive this report. Recipients must already be on the organization\'s list and confirmed; '
      + `add or confirm them on the Reports page (${LINK.reports}), then ask again.`);
  }
  if (refused.some((f) => f.startsWith('remove:'))) why.push('Some recipients to remove are not on this report.');
  if (refused.some((f) => f.startsWith('scope:'))) why.push('Some scope names do not resolve to one project of your organization.');
  return `${why.join(' ')} Refused: ${refused.join('; ')}.`;
}

type ResolvedReport =
  | { found: Record<string, unknown> }
  | { missing: true }
  | { ambiguous: Array<Record<string, unknown>> };

/**
 * The one report `report` names among `rows` (the org's live definitions): by id
 * first, else by name (folded). Shared by every tool that takes a report.
 */
function resolveReport(rows: ReadonlyArray<Record<string, unknown>>, report: string): ResolvedReport {
  const byId = rows.filter((d) => d.id === report);
  const matches = byId.length ? byId : rows.filter((d) => fold(d.name) === fold(report));
  if (matches.length === 0) return { missing: true };
  if (matches.length > 1) return { ambiguous: matches };
  return { found: matches[0]! };
}

/**
 * Why a report the platform paused cannot be resumed by an edit, by reason. Each
 * is lifted only by fixing its cause, and the scheduler re-pauses at the next run
 * otherwise; an entitlement pause is also billing's to lift (its resume path looks
 * for that exact reason, which a manual resume would erase).
 */
function systemPauseRefusal(reason: ReportPauseReason, id: string): string {
  switch (reason) {
    case 'entitlement':
      return 'This report was paused because the organization\'s Stakeholder Reports plan lapsed. It needs that plan again, and then '
        + `resumes on its own; Ask cannot resume it. See ${LINK.billing}.`;
    case 'owner_inactive':
      return 'This report was paused because its owner is no longer an active member. Transfer it to an active member on the Reports page '
        + `(${LINK.report(id)}); that resumes it. Ask cannot resume it or change its owner.`;
    case 'permission_lost':
      return 'This report was paused because its owner no longer holds a permission it needs. Transfer it to someone who does on the Reports '
        + `page (${LINK.report(id)}), or restore the owner's permission; Ask cannot resume it or change its owner.`;
  }
}

const isSystemPause = (v: unknown): v is ReportPauseReason => typeof v === 'string' && Object.hasOwn(REPORT_PAUSE_REASON_LABELS, v);

/** The read's `updatedAt` as the update route compares it (ISO, milliseconds), or null when it has none. */
function baseUpdatedAtOf(definition: Record<string, unknown>): string | null {
  const v = definition.updatedAt;
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/** The refusal for recipients named both to add and to remove, as the user named them (no address, capped). */
const bothAddedAndRemoved = (names: readonly string[]): string =>
  `A recipient cannot be both added and removed: ${names.map((n) => `"${noAddress(n).slice(0, CAP.name)}"`).join(', ')}.`;

/** A declined draft whose read failed: the reason in words and as a structured `unavailable` (R2). */
function readDeclined(kind: ProposalKind, what: string, unavailable: Unavailable): DeclinedProposal {
  return declined(kind, `${what}: ${unavailableText(unavailable)}`, { unavailable });
}

/** One definition as `list_reports` returns it (no recipients, sections, provider or owner id). */
function reportRow(d: Record<string, unknown>, userId: string) {
  const id = String(d.id);
  const scope = asRecord(d.scope);
  return {
    id,
    name: asUntrusted(d.name, CAP.name),
    template: labelOf(TEMPLATE_LABELS, d.template),
    cadence: labelOf(REPORT_CADENCE_LABELS, d.cadence),
    scope: labelOf(REPORT_SCOPE_KIND_LABELS, scope.kind),
    projects: asArray(scope.projects).length,
    active: d.isActive === true,
    pausedReason: labelOf(REPORT_PAUSE_REASON_LABELS, d.pausedReason),
    nextRunAt: str(d.nextRunAt),
    lastRunAt: str(d.lastRunAt),
    autoSend: d.autoSend === true,
    aiSummary: typeof d.aiProvider === 'string' && d.aiProvider.length > 0,
    recipients: asArray(d.recipients).length,
    owner: typeof d.ownerId === 'string' && d.ownerId === userId ? 'you' : 'another member',
    link: LINK.report(id),
  };
}

/** What every tool says of a run: id, period, version, status, when published, and its link. */
function runBasics(r: Record<string, unknown>, definitionId: string) {
  const id = String(r.id);
  return {
    id,
    period: asUntrusted(r.periodLabel, CAP.name),
    version: typeof r.version === 'number' ? r.version : null,
    status: labelOf(REPORT_RUN_STATUS_LABELS, r.status),
    published: typeof r.publishedAt === 'string',
    publishedAt: str(r.publishedAt),
    link: LINK.reportRun(definitionId, id),
  };
}

/** One run as `list_reports` returns it: no notes, draft text, failure text, snapshot or delivery detail. */
function runRow(r: Record<string, unknown>, definitionId: string) {
  const state = asRecord(r.delivery).state;
  const { link, ...basics } = runBasics(r, definitionId);
  return {
    ...basics,
    aiDraft: r.aiDraft !== null && r.aiDraft !== undefined,
    delivery: state === 'delivering' || state === 'delivered' || state === 'failed' ? state : null,
    link,
  };
}

// -----------------------------------------------------------------------------
// explain_report_run: a run's digest, in words
// -----------------------------------------------------------------------------

/** The note codes the composer writes, in Ask's words (never the note's own prose). */
const NOTE_TEXT: Readonly<Record<string, string>> = {
  missing_deploy_tag: 'Some pipelines\' deploys were not counted (they carry no deploy tags yet): this is not "zero deploys".',
  missing_commit_data: 'Lead time could not be measured for some environments: no deploy carried a commit timestamp.',
  low_sample: 'Small sample: read the counts, not the rate.',
  insufficient_sample: 'Some delivery measures had too few observations to rate this period.',
  section_failed: 'Could not be computed for this period.',
  section_locked: 'Locked on the organization\'s plan when this run was made.',
  rule_unavailable: 'Some needs-attention checks could not run this period: a pipeline not listed was not checked for those, so this is not an all-clear.',
};
/**
 * The headline labels the composer writes (reporting's snapshot-digest allowlist).
 * Any other label is not shown: the section's catalog label is, so the wording
 * stays Ask's own even if a route passes something through.
 */
const HEADLINE_LABELS: ReadonlySet<string> = new Set(['Success rate', 'Total', 'Deploys', 'Outdated']);
/** The codes a section's own `reading` already says (its state, its sample). */
const READ_CODES = new Set(['low_sample', 'insufficient_sample', 'section_failed', 'section_locked']);
const SAMPLES = ['ok', 'low', 'insufficient'] as const;
const SECTION_STATES = ['ok', 'locked', 'failed'] as const;
const DIRECTIONS = ['up', 'down', 'flat', 'unknown'] as const;

const isOneOf = <T extends string>(set: readonly T[], v: unknown): v is T => typeof v === 'string' && (set as readonly string[]).includes(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sectionLabel = (id: ReportSectionId): string => REPORT_SECTIONS[id].label;
const featureLabel = (f: unknown): string | null => (typeof f === 'string' && Object.hasOwn(FEATURE_METADATA, f) ? FEATURE_METADATA[f as FeatureFlag].label : null);
const noteTexts = (codes: unknown, skip: ReadonlySet<string> = new Set()): string[] =>
  [...new Set(asArray(codes).filter((c): c is string => typeof c === 'string' && Object.hasOwn(NOTE_TEXT, c) && !skip.has(c)))].map((c) => NOTE_TEXT[c]!);

/**
 * A change versus the previous period, in words. `unknown` means the previous
 * period could not be compared: "not comparable", never "no change". A null
 * percent off a known direction is a change from zero, which has no percentage.
 */
function changeText(change: { absolute: number; percent: number | null; direction: (typeof DIRECTIONS)[number] }, unit: string | undefined): string {
  if (change.direction === 'unknown') return 'Not comparable with the previous period: it could not be compared, so the change is unknown (not zero).';
  if (change.direction === 'flat') return 'No change on the previous period.';
  const size = `${Math.abs(change.absolute)}${unit === '%' ? ' points' : ''}`;
  const way = change.direction === 'up' ? 'up' : 'down';
  if (change.percent === null) return `${way === 'up' ? 'Up' : 'Down'} ${size} from zero on the previous period (no percentage: the previous period was 0).`;
  return `${way === 'up' ? 'Up' : 'Down'} ${size} (${change.percent > 0 ? '+' : ''}${change.percent}%) on the previous period.`;
}

/** One digest section, shaped and worded; null for one outside the catalog. */
function explainSection(raw: Record<string, unknown>) {
  if (!isOneOf(REPORT_SECTION_IDS, raw.id) || !isOneOf(SECTION_STATES, raw.state)) return null;
  const id = raw.id;
  const sample = isOneOf(SAMPLES, raw.sample) ? raw.sample : 'ok';
  const h = asRecord(raw.headline);
  const headline = finite(h.value)
    ? { ...(typeof h.label === 'string' && HEADLINE_LABELS.has(h.label) ? { label: h.label } : {}), value: h.value, ...(h.unit === '%' ? { unit: '%' } : {}) }
    : null;
  const c = asRecord(raw.change);
  const change = finite(c.absolute) && isOneOf(DIRECTIONS, c.direction)
    ? { absolute: c.absolute, percent: finite(c.percent) ? c.percent : null, direction: c.direction }
    : null;
  const sampleSize = finite(raw.sampleSize) ? raw.sampleSize : null;

  const words: string[] = [];
  if (raw.state === 'locked') {
    const feature = featureLabel(raw.requiresFeature);
    words.push(`Locked when this run was made: the organization's plan did not include ${feature ? `the ${feature} feature` : 'the feature it needs'} then. `
      + 'The plan may have changed since; a newer run would show it.');
  } else if (raw.state === 'failed') {
    words.push('Could not be computed when this run was made; the rest of the report is unaffected.');
  } else {
    if (headline) words.push(`${headline.label ?? sectionLabel(id)} ${headline.value}${headline.unit ?? ''}.`);
    else words.push('No single headline number; open the run for the detail.');
    if (headline && change) words.push(changeText(change, headline.unit));
    if (sample === 'low') words.push(`Small sample${sampleSize !== null ? ` (${sampleSize} observation${sampleSize === 1 ? '' : 's'})` : ''}: read the counts, not the rate.`);
    if (sample === 'insufficient') words.push('Not enough data to rate this period.');
  }

  return {
    id,
    section: sectionLabel(id),
    state: raw.state,
    reading: words.join(' '),
    ...(headline ? { headline } : {}),
    ...(change ? { change } : {}),
    ...(sampleSize !== null ? { sampleSize } : {}),
    sample,
    notes: noteTexts(raw.notes, READ_CODES),
  };
}

/** The newer version that replaced a run: its link, and whether it is published (null when unknown). */
interface NewerVersion { link: string; published: boolean | null }

/** What a run's status means for reading it, when it is not simply the published report. */
function runNotices(d: Record<string, unknown>, newer: NewerVersion | null): string[] {
  const notices: string[] = [];
  if (newer && d.status === 'published' && newer.published === false) {
    notices.push(`A newer version of this period's report was generated and is not published yet (${newer.link}); this run is the version that was published.`);
  } else if (newer) {
    notices.push(`Superseded: a newer version of this period's report replaced it; read that one (${newer.link}).`);
  }
  switch (d.status) {
    case 'ready_for_review':
      notices.push('Not yet published: the report lead has not sent this run, and it can still be regenerated.');
      break;
    case 'drafting':
      notices.push('Still being composed: it has no sections yet.');
      break;
    case 'failed':
      notices.push('This run failed, so it has no report. Open it for the reason, or generate the period again on the Reports page.');
      break;
    default:
      break;
  }
  return notices;
}

/**
 * The published runs among `runs` that no newer PUBLISHED version replaced, in
 * the list's order. A version regenerated since and still awaiting review does
 * not displace the one recipients got.
 */
function publishedRuns(runs: ReadonlyArray<Record<string, unknown>>): Array<Record<string, unknown>> {
  const published = runs.filter((r) => r.status === 'published');
  const publishedIds = new Set(published.map((r) => r.id));
  return published.filter((r) => !(typeof r.supersededBy === 'string' && publishedIds.has(r.supersededBy)));
}

/**
 * The run `asked` names among a report's runs (newest first): by id, else by
 * period label (folded), preferring the version that was published, else the
 * newest version.
 */
function runNamed(runs: ReadonlyArray<Record<string, unknown>>, asked: string): Record<string, unknown> | undefined {
  const byId = runs.find((r) => r.id === asked);
  if (byId) return byId;
  const byPeriod = runs.filter((r) => fold(r.periodLabel) === fold(asked));
  return publishedRuns(byPeriod)[0] ?? byPeriod[0];
}

/** What each tool needs to be offered, and whose rows it reads (rule R5). */
export const reportToolMeta = {
  // A draft: offered without the permission to apply (see create.ts); the add-on is
  // needed for the route to exist at all.
  propose_report: { requires: { feature: 'stakeholder_reports' }, scope: 'own-org' },
  // An edit must read the report it changes, so it needs reports:read to be offered;
  // reports:write (to apply) is the draft's appliability, as for every draft.
  propose_report_edit: { requires: { permission: 'reports:read', feature: 'stakeholder_reports' }, scope: 'own-org' },
  list_reports: { requires: { permission: 'reports:read', feature: 'stakeholder_reports' }, scope: 'own-org' },
  explain_report_run: { requires: { permission: 'reports:read', feature: 'stakeholder_reports' }, scope: 'own-org' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

const NameList = (max: number, each: number) => z.array(z.string().trim().min(1).max(each)).min(1).max(max);

export function reportTools(deps: AgentToolDeps): ToolSet {
  const { reporting, pipeline, profile, userId } = deps;
  /** A row with no org of its own (the route pinned it) is kept; one naming another org is not. */
  const notForeign = (r: Record<string, unknown>) => ownerOf(r.orgId, deps, { parent: false }) !== null;
  // The ORG's features, as the report renders them: a superadmin caller does not unlock a section.
  const hasFeature = (f: string) => (profile.features as readonly string[]).includes(f);

  /** The org's live definitions, own rows only. */
  const readDefinitions = () => settleRead(async () => asArray(asRecord(unwrap(await reporting.get(DEFINITIONS))).definitions)
    .map(asRecord).filter((d) => notForeign(d) && !d.deletedAt));
  /** The org's distribution list, own rows only. */
  const readRecipients = () => settleRead(async () => asArray(asRecord(unwrap(await reporting.get(RECIPIENTS))).recipients).map(asRecord).filter(notForeign));
  /** The pipelines a projects scope resolves against. */
  const readPipelines = () =>
    settleRead(async () => listPage(await pipeline.get(`/pipelines?limit=${PIPELINE_READ}&fields=orgId,pipelineName,project`), 'pipelines'));

  return {
    propose_report: tool({
      description:
        'Draft a NEW stakeholder report definition for the user to review and create. To change, pause or resume an existing '
        + 'report use propose_report_edit; to delete one, link the Reports page. Recipients must already be on the org\'s recipient '
        + 'list and confirmed (name them); scope names are pipelines or projects. The draft always has auto-send off and no AI summary. '
        + 'Never adds addresses, runs, publishes or shares a report.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.name).describe('The report\'s name'),
        template: z.enum(REPORT_TEMPLATE_IDS),
        cadence: z.enum(REPORT_CADENCES).optional().describe('Omit for the template\'s own cadence'),
        sections: z.array(z.enum(REPORT_SECTION_IDS)).min(1).max(REPORT_DEFINITION_LIMITS.sections).optional()
          .describe('Omit for the template\'s sections'),
        scope: z.object({
          kind: z.enum(REPORT_SCOPE_KINDS).describe('org, projects, or rollup (this org and its teams)'),
          names: NameList(REPORT_DEFINITION_LIMITS.projects, REPORT_DEFINITION_LIMITS.projectName).optional()
            .describe('For a projects scope only: pipeline or project names'),
        }),
        recipients: NameList(REPORT_DEFINITION_LIMITS.recipients, 320).optional()
          .describe('Existing recipients by display name (or the address the user gave)'),
        timezone: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.timezone).optional().describe('IANA timezone; omit for the org default'),
        weekStart: z.enum(WEEK_STARTS).optional().describe('Omit for the org default'),
      }),
      execute: async ({ name, template, cadence, sections, scope, recipients, timezone, weekStart }): Promise<ReportProposal | DeclinedProposal> => {
        if (timezone !== undefined && !isValidTimezone(timezone)) {
          return declined('report', `"${noAddress(timezone)}" is not a timezone the report accepts. Use an IANA name such as Europe/Berlin, or omit it for the organization's default.`);
        }
        const names = scope.names ?? [];
        if (scope.kind === 'projects' && names.length === 0) {
          return declined('report', 'A projects scope needs the pipelines or projects it covers. Name them, or use the whole organization.');
        }
        if (scope.kind !== 'projects' && names.length > 0) {
          return declined('report', `Scope names are only used for a projects scope; a "${scope.kind}" report covers ${scope.kind === 'org' ? 'the whole organization' : 'this organization and its teams'}.`);
        }

        // Up to three reads, in parallel, each only when needed (R4).
        const [recipientRead, pipelineRead, definitionRead] = await Promise.all([
          recipients?.length ? readRecipients() : null,
          scope.kind === 'projects' ? readPipelines() : null,
          readDefinitions(),
        ]);

        // A failed read declines only the part that needed it.
        if (recipientRead && !recipientRead.ok) {
          return readDeclined('report', 'Could not read the organization\'s report recipients, so the named recipients could not be checked', recipientRead.unavailable);
        }
        if (pipelineRead && !pipelineRead.ok) {
          return readDeclined('report', 'Could not read the organization\'s pipelines, so the named projects could not be checked', pipelineRead.unavailable);
        }

        const refused: string[] = [];

        // Recipients: the org's existing, confirmed ones, by id, display name or address.
        const chosen: Array<{ id: string; name: string }> = [];
        if (recipientRead?.ok) {
          for (const asked of recipients ?? []) {
            const hit = deliverableRecipient(recipientRead.value, asked);
            if ('refused' in hit) { refused.push(hit.refused); continue; }
            const id = String(hit.row.id);
            if (!chosen.some((c) => c.id === id)) chosen.push({ id, name: recipientName(hit.row) });
          }
        }

        // Projects: each name is a pipeline (mapped to its project) or a project, own org only.
        const resolved = pipelineRead?.ok ? resolveProjects(pipelineRead.value, names, notForeign) : { projects: [], refused: [] };
        refused.push(...resolved.refused);
        const projects = resolved.projects;

        // The whole draft is declined: the refused names are in the error, not in
        // `refusedFields`, which a card reads as fields left out of a draft it shows.
        if (refused.length > 0) return declined('report', refusalText(refused));

        // Duplicates: a yes/no only; no stored name is returned.
        const notices: string[] = [];
        let duplicateCheck: { unavailable: Unavailable } | undefined;
        if (definitionRead.ok) {
          if (definitionRead.value.some((d) => fold(d.name) === fold(name))) {
            return declined('report', `Your organization already has a report with this name. Pick another name, or open the existing one on the Reports page (${LINK.reports}).`);
          }
        } else {
          duplicateCheck = { unavailable: definitionRead.unavailable };
          notices.push(`Couldn't check for an existing report with this name: ${unavailableText(definitionRead.unavailable)}`);
        }

        const chosenSections: ReportSectionId[] = [...new Set(sections ?? [])];
        const effective = chosenSections.length > 0 ? chosenSections : REPORT_TEMPLATES[template].sections;
        const lockedSections = lockedReportSections(effective, hasFeature);
        if (lockedSections.length > 0) {
          notices.push(`${lockedSections.length} section${lockedSections.length === 1 ? ' is' : 's are'} locked on your organization's plan: they show as locked and the report still delivers.`);
        }
        if (timezone === undefined) notices.push('Timezone: your organization\'s default.');
        if (weekStart === undefined) notices.push('Week start: your organization\'s default.');

        const draft: ReportDefinitionDraft = {
          name,
          template,
          cadence: cadence ?? REPORT_TEMPLATES[template].cadence,
          sections: chosenSections,
          scope: scope.kind === 'projects' ? { kind: 'projects', projects } : { kind: scope.kind },
          recipientIds: chosen.map((c) => c.id),
          ...(timezone !== undefined ? { timezone } : {}),
          ...(weekStart !== undefined ? { weekStart } : {}),
        };

        return {
          kind: 'report',
          draft,
          recipients: chosen,
          lockedSections,
          ...(notices.length ? { notices } : {}),
          ...(duplicateCheck ? { duplicateCheck } : {}),
          commit: commitFor(scope.kind === 'rollup'),
          description: DRAFT_DESCRIPTION,
          refusedFields: [],
          provenance: ASK_PROVENANCE,
        };
      },
    }),

    propose_report_edit: tool({
      description:
        'Draft a CHANGE to an existing stakeholder report for the user to review and apply: rename it, or change its template, '
        + 'cadence, sections (the complete new list), scope, recipients (add or remove people already on the org\'s list), timezone '
        + 'or week start; or pause (active false) or resume (active true) it. Only the changes are sent. Never turns on auto-send or '
        + 'the AI summary, adds an address or changes the owner. A timezone or week start can be set, not reset to the org default. '
        + 'To delete a report, link the Reports page.',
      inputSchema: z.object({
        report: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.name).describe('The report\'s name or id'),
        changes: z.object({
          name: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.name).optional().describe('A new name'),
          template: z.enum(REPORT_TEMPLATE_IDS).optional().describe('Also resets the sections to the template\'s unless sections are given'),
          cadence: z.enum(REPORT_CADENCES).optional(),
          sections: z.array(z.enum(REPORT_SECTION_IDS)).min(1).max(REPORT_DEFINITION_LIMITS.sections).optional()
            .describe('The complete new section list, in order'),
          scope: z.object({
            kind: z.enum(REPORT_SCOPE_KINDS).describe('org, projects, or rollup (this org and its teams)'),
            names: NameList(REPORT_DEFINITION_LIMITS.projects, REPORT_DEFINITION_LIMITS.projectName).optional()
              .describe('For a projects scope only: pipeline or project names'),
          }).optional(),
          recipients: z.object({
            add: NameList(REPORT_DEFINITION_LIMITS.recipients, 320).optional().describe('Existing org recipients by display name (or the address the user gave)'),
            remove: NameList(REPORT_DEFINITION_LIMITS.recipients, 320).optional().describe('Recipients of this report by display name (or address)'),
          }).optional(),
          timezone: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.timezone).optional().describe('IANA timezone'),
          weekStart: z.enum(WEEK_STARTS).optional(),
          active: z.boolean().optional().describe('false pauses the report; true resumes it'),
        }).describe('Only what changes'),
      }),
      execute: async ({ report, changes }): Promise<ReportEditProposal | DeclinedProposal> => {
        const kind = 'report-edit';
        const add = changes.recipients?.add ?? [];
        const remove = changes.recipients?.remove ?? [];
        const scopeNames = changes.scope?.names ?? [];

        // Checks that need no read (R4: decline before spending one).
        const named = Object.entries(changes).filter(([k, v]) => v !== undefined && !(k === 'recipients' && add.length + remove.length === 0));
        if (named.length === 0) {
          return declined(kind, 'Name what to change: the name, template, cadence, sections, scope, recipients to add or remove, timezone, week start, or pause / resume.');
        }
        if (changes.timezone !== undefined && !isValidTimezone(changes.timezone)) {
          return declined(kind, `"${noAddress(changes.timezone)}" is not a timezone the report accepts. Use an IANA name such as Europe/Berlin.`);
        }
        if (changes.scope?.kind === 'projects' && scopeNames.length === 0) {
          return declined(kind, 'A projects scope needs the pipelines or projects it covers. Name them, or use the whole organization.');
        }
        if (changes.scope && changes.scope.kind !== 'projects' && scopeNames.length > 0) {
          return declined(kind, `Scope names are only used for a projects scope; a "${changes.scope.kind}" report covers ${changes.scope.kind === 'org' ? 'the whole organization' : 'this organization and its teams'}.`);
        }
        const both = add.filter((a) => remove.some((r) => fold(r) === fold(a)));
        if (both.length > 0) return declined(kind, bothAddedAndRemoved(both));

        // Up to three reads, in parallel (R4): the report (always: it is what is edited,
        // and the rename duplicate check), the distribution list when recipients change,
        // the pipelines when the scope becomes a projects one.
        const [definitionRead, recipientRead, pipelineRead] = await Promise.all([
          readDefinitions(),
          add.length + remove.length > 0 ? readRecipients() : null,
          changes.scope?.kind === 'projects' ? readPipelines() : null,
        ]);
        if (!definitionRead.ok) return readDeclined(kind, 'Could not read the organization\'s reports, so the report could not be found', definitionRead.unavailable);
        const match = resolveReport(definitionRead.value, report);
        if ('missing' in match) {
          return declined(kind, `No report by that name or id in your organization. List them with list_reports, or open the Reports page (${LINK.reports}).`);
        }
        if ('ambiguous' in match) {
          const which = match.ambiguous.slice(0, MAX_ROWS).map((d) => `${String(d.id)} (${labelOf(TEMPLATE_LABELS, d.template) ?? 'report'}, ${labelOf(REPORT_CADENCE_LABELS, d.cadence) ?? 'unknown cadence'})`);
          return declined(kind, `More than one report has that name. Ask which one they mean, then name it by id: ${which.join('; ')}.`);
        }
        const definition = match.found;
        const id = String(definition.id);
        const current = readReportEditState(definition);
        // Without the read's updatedAt, Apply could not be refused when the report changed since.
        const baseUpdatedAt = baseUpdatedAtOf(definition);
        if (!current || baseUpdatedAt === null) {
          return declined(kind, `This report's stored settings are not ones Ask can edit. Edit it on the Reports page (${LINK.report(id)}).`);
        }
        if (recipientRead && !recipientRead.ok) {
          return readDeclined(kind, 'Could not read the organization\'s report recipients, so the recipients could not be changed', recipientRead.unavailable);
        }
        if (pipelineRead && !pipelineRead.ok) {
          return readDeclined(kind, 'Could not read the organization\'s pipelines, so the named projects could not be checked', pipelineRead.unavailable);
        }

        // A report the platform paused resumes when its cause is fixed, not by an edit.
        if (changes.active === true && !current.isActive && isSystemPause(definition.pausedReason)) {
          return declined(kind, systemPauseRefusal(definition.pausedReason, id));
        }
        // A rename to a name another of the org's reports has (the report itself excluded).
        if (changes.name !== undefined && definitionRead.value.some((d) => String(d.id) !== id && fold(d.name) === fold(changes.name))) {
          return declined(kind, `Your organization already has another report with this name. Pick another name, or open the existing one on the Reports page (${LINK.reports}).`);
        }

        const notices: string[] = [];
        const refused: string[] = [];

        // Template: a new one resets the sections unless the user named them, as the route would.
        const template = changes.template ?? current.template;
        const templateChanged = template !== current.template;
        let sections: readonly ReportSectionId[] = changes.sections ? [...new Set(changes.sections)] : current.sections;
        if (templateChanged && !changes.sections) {
          sections = REPORT_TEMPLATES[template].sections;
          notices.push(`Changing the template resets the sections to the ${REPORT_TEMPLATES[template].label} template's own. Name sections to keep others.`);
        }
        const cadence = changes.cadence ?? current.cadence;
        if (templateChanged && !changes.cadence && REPORT_TEMPLATES[template].cadence !== cadence) {
          notices.push(`The ${REPORT_TEMPLATES[template].label} template is usually ${REPORT_CADENCE_LABELS[REPORT_TEMPLATES[template].cadence].toLowerCase()}; `
            + `this report stays ${REPORT_CADENCE_LABELS[cadence].toLowerCase()} unless the cadence is changed too.`);
        }

        // Scope: a projects scope's names resolve to this org's projects.
        let scope: ReportEditState['scope'] = current.scope;
        if (changes.scope) {
          if (changes.scope.kind === 'projects') {
            const resolved = pipelineRead?.ok ? resolveProjects(pipelineRead.value, scopeNames, notForeign) : { projects: [], refused: [] };
            refused.push(...resolved.refused);
            scope = { kind: 'projects', projects: resolved.projects };
          } else {
            scope = { kind: changes.scope.kind };
          }
        }

        // Recipients: the list as it stands (ids no longer on the org's list dropped, or
        // re-sending it would be refused), minus removals, plus deliverable additions.
        let recipients: readonly string[] = current.recipients;
        const recipientNames: Record<string, string> = {};
        if (recipientRead?.ok) {
          const live = new Map(recipientRead.value.map((r) => [String(r.id), r]));
          const gone = current.recipients.filter((rid) => !live.has(rid));
          const kept = current.recipients.filter((rid) => live.has(rid));
          const onReport = kept.map((rid) => live.get(rid)!);
          const removed = new Set<string>();
          for (const asked of remove) {
            // Removing needs no deliverability: dropping a bouncing address is the usual reason.
            const found = recipientsNamed(onReport, asked);
            if (found.length === 1) removed.add(String(found[0]!.id));
            else refused.push(`${shownAs('remove', asked)} (${found.length === 0 ? 'not a recipient of this report' : 'matches more than one recipient'})`);
          }
          const added: string[] = [];
          const addedAndRemoved: string[] = [];
          for (const asked of add) {
            const hit = deliverableRecipient(recipientRead.value, asked);
            if ('refused' in hit) { refused.push(hit.refused); continue; }
            const rid = String(hit.row.id);
            // Named once to add and once to remove under two names (an id and a display name).
            if (removed.has(rid)) { addedAndRemoved.push(asked); continue; }
            if (!kept.includes(rid) && !added.includes(rid)) added.push(rid);
          }
          if (addedAndRemoved.length > 0) return declined(kind, bothAddedAndRemoved(addedAndRemoved));
          recipients = [...kept.filter((rid) => !removed.has(rid)), ...added];
          for (const rid of [...kept, ...added]) recipientNames[rid] = recipientName(live.get(rid)!);
          for (const rid of gone) recipientNames[rid] = GONE_RECIPIENT;
          if (gone.length > 0) {
            notices.push(`${gone.length} recipient${gone.length === 1 ? ' is' : 's are'} no longer on the organization's recipient list, so ${gone.length === 1 ? 'it is' : 'they are'} dropped from this report.`);
          }
          if (recipients.length > REPORT_DEFINITION_LIMITS.recipients) {
            return declined(kind, `A report can have at most ${REPORT_DEFINITION_LIMITS.recipients} recipients; this change would give it ${recipients.length}.`);
          }
        }

        if (refused.length > 0) return declined(kind, refusalText(refused));

        const proposed: ReportEditState = {
          name: changes.name ?? current.name,
          template,
          cadence,
          sections,
          scope,
          recipients,
          timezone: changes.timezone ?? current.timezone,
          weekStart: changes.weekStart ?? current.weekStart,
          isActive: changes.active ?? current.isActive,
          // Never changed by an edit; carried only because it decides what new recipients need.
          autoSend: current.autoSend,
        };

        // Exactly what Apply sends, judged by the schema the update route parses with.
        const patch = buildReportDefinitionPatch(current, proposed);
        const changedFields = Object.keys(patch) as ReportEditField[];
        if (changedFields.length === 0) return declined(kind, 'The report already has those settings: nothing to change.');
        const verdict = reportDefinitionPatch.safeParse(patch);
        if (!verdict.success) return declined(kind, `The change is not one the report update accepts: ${schemaProblems(verdict.error)}.`);

        const lockedSections = changedFields.includes('sections') ? lockedReportSections(proposed.sections, hasFeature) : [];
        if (lockedSections.length > 0) {
          notices.push(`${lockedSections.length} section${lockedSections.length === 1 ? ' is' : 's are'} locked on your organization's plan: they show as locked and the report still delivers.`);
        }
        const ownedByCaller = typeof definition.ownerId === 'string' && definition.ownerId === userId;
        if (!ownedByCaller) {
          notices.push('Owned by another member: its scheduled runs keep running as them, with their access.');
          if (changedFields.includes('scope') && proposed.scope.kind === 'rollup') {
            notices.push('A rollup report runs as its owner, so the owner must hold "Roll up team reports" (reports:rollup), '
              + 'or the next scheduled run pauses the report (permission_lost).');
          }
        }
        if (changedFields.includes('isActive') && proposed.isActive) notices.push('Resuming schedules its next run from its cadence.');

        return {
          kind,
          id,
          target: asUntrusted(current.name, CAP.name) ?? 'Report',
          changedFields,
          current,
          proposed,
          changedPaths: [],
          recipientNames,
          lockedSections,
          ...(notices.length ? { notices } : {}),
          baseUpdatedAt,
          commit: EDIT_COMMIT,
          description: EDIT_DESCRIPTION,
          refusedFields: [],
          provenance: ASK_PROVENANCE,
        };
      },
    }),

    list_reports: tool({
      description:
        'List the organization\'s stakeholder reports (name, template, cadence, scope, active or paused and why, next and last '
        + 'run, recipient count, owner as you / another member, link). Name a report (or its id) to also get its last 12 runs, '
        + 'each linked to its review screen. For a PDF or a shared copy, link the run: the user chooses PDF or Share link there. '
        + 'Read-only.',
      inputSchema: z.object({
        report: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.name).optional().describe('A report name or id'),
      }),
      execute: async ({ report }) => {
        const read = await readDefinitions();
        if (!read.ok) return { unavailable: read.unavailable, link: LINK.reports };
        const rows = read.value;

        if (report === undefined) {
          const newest = [...rows].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
          return {
            reports: newest.slice(0, MAX_REPORTS).map((d) => reportRow(d, userId)),
            hasMore: newest.length > MAX_REPORTS,
            pdf: PDF_HINT,
            link: LINK.reports,
          };
        }

        const match = resolveReport(rows, report);
        if ('missing' in match) {
          return { unavailable: { kind: 'not_found', message: 'No report by that name or id in your organization.' } satisfies Unavailable, link: LINK.reports };
        }
        if ('ambiguous' in match) {
          return {
            ambiguous: true,
            message: 'More than one report has that name. Ask which one they mean.',
            matches: match.ambiguous.slice(0, MAX_ROWS).map((d) => reportRow(d, userId)),
          };
        }

        const definition = match.found;
        const id = String(definition.id);
        const runs = await settleRead(async () => asArray(asRecord(unwrap(await reporting.get(runsOf(id)))).runs).map(asRecord).filter(notForeign));
        return {
          report: reportRow(definition, userId),
          runs: runs.ok
            ? { rows: runs.value.slice(0, MAX_RUNS).map((r) => runRow(r, id)), hasMore: runs.value.length > MAX_RUNS }
            : { unavailable: runs.unavailable },
          pdf: PDF_HINT,
        };
      },
    }),

    explain_report_run: tool({
      description:
        'Explain what one stakeholder report run said, section by section: each headline number, its change on the previous '
        + 'period, small or insufficient samples, and locked or failed sections, with the run\'s link. Defaults to the latest '
        + 'published run; name a run by id or period label (e.g. 2026-W37) for another. Numbers only: never pipeline names, '
        + 'notes or failure text. Read-only.',
      inputSchema: z.object({
        report: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.name).describe('The report\'s name or id'),
        run: ResourceId.optional().describe('A run id (from list_reports) or period label; omit for the latest published run'),
      }),
      execute: async ({ report, run }) => {
        // Read 1: the report.
        const read = await readDefinitions();
        if (!read.ok) return { unavailable: read.unavailable, link: LINK.reports };
        const match = resolveReport(read.value, report);
        if ('missing' in match) {
          return { unavailable: { kind: 'not_found', message: 'No report by that name or id in your organization.' } satisfies Unavailable, link: LINK.reports };
        }
        if ('ambiguous' in match) {
          return {
            ambiguous: true,
            message: 'More than one report has that name. Ask which one they mean.',
            matches: match.ambiguous.slice(0, MAX_ROWS).map((d) => reportRow(d, userId)),
          };
        }
        const id = String(match.found.id);
        const reportOut = { id, name: asUntrusted(match.found.name, CAP.name), link: LINK.report(id) };

        // Read 2: its runs, newest first — which run, and (by id or period) that it is this report's.
        const runs = await settleRead(async () => asArray(asRecord(unwrap(await reporting.get(runsOf(id)))).runs).map(asRecord).filter(notForeign));
        let chosen: Record<string, unknown> | undefined;
        if (run === undefined) {
          if (!runs.ok) return { report: reportOut, unavailable: runs.unavailable };
          chosen = publishedRuns(runs.value)[0];
          if (!chosen) {
            const newest = runs.value[0];
            return {
              report: reportOut,
              message: newest ? 'No published run yet. The newest run is below; open it to review or publish it.' : 'No published run yet: this report has not run.',
              newest: newest ? runRow(newest, id) : null,
            };
          }
        } else if (runs.ok) {
          chosen = runNamed(runs.value, run);
        }

        // Read 3: the run's digest. A run not among the runs read (an older one, or the
        // list unreadable) is read by the id given, and checked against the report below.
        const runId = chosen ? String(chosen.id) : run!;
        const digestRead = await settleRead(async () => asRecord(asRecord(unwrap(await reporting.get(digestOf(runId)))).digest));
        if (!digestRead.ok) {
          const unavailable: Unavailable = digestRead.unavailable.kind === 'not_found'
            ? { kind: 'not_found', message: 'No run of this report by that id or period.' }
            : digestRead.unavailable;
          return { report: reportOut, ...(chosen ? { run: runBasics(chosen, id) } : {}), unavailable };
        }
        const d = digestRead.value;
        if (d.definitionId !== id || d.runId !== runId) {
          return { report: reportOut, unavailable: { kind: 'not_found', message: 'That run is not one of this report\'s runs.' } satisfies Unavailable };
        }

        const newerId = typeof d.supersededBy === 'string' && d.supersededBy ? d.supersededBy : null;
        const newerRow = newerId && runs.ok ? runs.value.find((r) => r.id === newerId) : undefined;
        const newer: NewerVersion | null = newerId
          ? { link: LINK.reportRun(id, newerId), published: newerRow ? newerRow.status === 'published' : null }
          : null;
        const sections = asArray(d.sections).map(asRecord).map(explainSection).filter((x) => x !== null)
          .slice(0, REPORT_DEFINITION_LIMITS.sections);
        const notices = runNotices(d, newer);
        return {
          report: reportOut,
          run: { ...runBasics({ ...d, id: runId }, id), superseded: newer !== null, ...(newer ? { newerVersion: newer.link } : {}) },
          ...(notices.length ? { notices } : {}),
          sections,
          reportNotes: noteTexts(d.notes),
          pdf: PDF_HINT,
        };
      },
    }),
  } satisfies Record<keyof typeof reportToolMeta, unknown>;
}
