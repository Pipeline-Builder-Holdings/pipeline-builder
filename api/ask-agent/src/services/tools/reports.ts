// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Stakeholder reports: draft a new one (`propose_report`), and find the ones the
 * org has, with their recent runs (`list_reports`).
 *
 * `propose_report` only CREATES. It returns a draft definition card; Apply sends
 * api-core's `buildReportDefinitionRequest(draft)` to
 * `POST /reports/stakeholder/definitions` in the user's own session, validated
 * there by the same shared schema. What it never does, because each one sends
 * email, publishes, or is someone else's decision: add a recipient address (that
 * mails a confirmation), run, publish or share a report, turn on auto-send or the
 * AI summary, edit or delete a definition, or touch the org's report policy. The
 * card links to the Reports page for those.
 *
 * `list_reports` points people one click from a PDF: it links a run's review
 * screen, where the PDF and Share link buttons are. It never renders a PDF
 * (`GET /runs/:id/pdf` starts a Chromium render) and never mints a share link.
 *
 * Reads (R1, R4): at most three GETs a call, each side-effect reviewed —
 * `/reports/stakeholder/definitions`, `/reports/stakeholder/recipients`,
 * `/reports/stakeholder/definitions/:id/runs` (all `reports:read`, no write, no
 * audit row) and the pipeline list (`pipelines:read`). Ask's on-behalf marker
 * keeps them off the apiCalls meter.
 *
 * Shaping (R3, R6): nothing of a recipient but its id and display name (an
 * address in a display name is masked); no lead notes, AI draft text, share
 * tokens, section values, build error text or AI provider; an owner is "you" or
 * "another member". Report names go through `asUntrusted`. Rows naming another
 * org are dropped (R5); the reporting routes pin the token's org anyway.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import {
  isValidTimezone,
  lockedReportSections,
  REPORT_CADENCE_LABELS,
  REPORT_CADENCES,
  REPORT_DEFINITION_LIMITS,
  REPORT_PAUSE_REASON_LABELS,
  REPORT_RUN_STATUS_LABELS,
  REPORT_SCOPE_KIND_LABELS,
  REPORT_SCOPE_KINDS,
  REPORT_SECTION_IDS,
  REPORT_TEMPLATE_IDS,
  REPORT_TEMPLATES,
  WEEK_STARTS,
} from '@pipeline-builder/api-core';
import type { ReportDefinitionDraft, ReportSectionId } from '@pipeline-builder/api-core';
import type { AskToolName } from '@pipeline-builder/api-core/ai-catalog';
import { z } from 'zod';

import type { CommitTarget, DeclinedProposal, ReportProposal } from '../proposals.js';
import { ASK_PROVENANCE, declined } from '../proposals.js';
import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, listPage, settleRead, unwrap } from '../tool-helpers.js';
import type { Unavailable } from '../tool-helpers.js';
import { CAP, LINK, MAX_ROWS, ownerOf, unavailableText } from './shapes.js';

const DEFINITIONS = '/reports/stakeholder/definitions';
const RECIPIENTS = '/reports/stakeholder/recipients';
const runsOf = (definitionId: string) => `${DEFINITIONS}/${encodeURIComponent(definitionId)}/runs`;

/** How many reports `list_reports` lists. */
const MAX_REPORTS = 50;
/** How many of one report's runs `list_reports` lists. */
const MAX_RUNS = 12;
/** How many pipelines are read to resolve a projects scope (the route's page cap is higher). */
const PIPELINE_READ = 500;

const COMMIT_PATH = '/reports/stakeholder/definitions';
const commitFor = (rollup: boolean): CommitTarget => ({
  service: 'reporting', method: 'POST', path: COMMIT_PATH, permission: rollup ? 'reports:rollup' : 'reports:write',
});

/** What the card says about delivery, and what the draft never turns on (decisions 2, 4, 16). */
const DRAFT_DESCRIPTION = 'Auto-send is off: the report lead reviews each run before it is sent. '
  + 'The AI summary is off; it can be turned on later on the Reports page, where it uses your organization\'s own saved key. '
  + 'When published: emailed to the recipients, shown in-app to report readers, and posted to your organization\'s enabled Slack/Teams alert destinations.';

/** How a PDF or a shared copy is had (the tool makes neither). */
const PDF_HINT = 'To get a PDF: open the run (its link) and choose PDF. A copy for someone outside the organization is made from that same screen with '
  + 'Share link, and only when the organization allows external sharing. Ask does not make PDFs or share links.';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Text with any address in it replaced (rule R3). */
const noAddress = (text: string): string => text.replace(EMAIL, '[email]');

/** A label from a closed table, or null for a value outside it. */
function labelOf<T extends string>(table: Readonly<Record<T, string>>, value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(table, value) ? table[value as T] : null;
}

const fold = (s: unknown): string => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Why a recipient cannot receive a report, from the recipients route's own fields, or null when it can. */
const RECIPIENT_BLOCKS: Readonly<Record<string, string>> = {
  pending_verification: 'awaiting confirmation of their address',
  pending_approval: 'awaiting an admin\'s approval',
  unsubscribed: 'unsubscribed',
  bouncing: 'their address is bouncing',
  removed: 'removed',
};
function recipientBlock(r: Record<string, unknown>): string | null {
  if (r.verified !== true) return RECIPIENT_BLOCKS.pending_verification!;
  if (r.unsubscribed === true) return RECIPIENT_BLOCKS.unsubscribed!;
  if (r.deliverable !== false) return null;
  return typeof r.blockedReason === 'string' && Object.hasOwn(RECIPIENT_BLOCKS, r.blockedReason) ? RECIPIENT_BLOCKS[r.blockedReason]! : 'not deliverable';
}

/** One definition as `list_reports` returns it (no recipients, sections, provider or owner id). */
function reportRow(d: Record<string, unknown>, userId: string) {
  const id = String(d.id);
  const scope = asRecord(d.scope);
  return {
    id,
    name: asUntrusted(d.name, CAP.name),
    template: labelOf(Object.fromEntries(REPORT_TEMPLATE_IDS.map((t) => [t, REPORT_TEMPLATES[t].label])) as Record<string, string>, d.template),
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

/** One run as `list_reports` returns it: no notes, draft text, failure text, snapshot or delivery detail. */
function runRow(r: Record<string, unknown>, definitionId: string) {
  const id = String(r.id);
  const state = asRecord(r.delivery).state;
  return {
    id,
    period: asUntrusted(r.periodLabel, CAP.name),
    version: typeof r.version === 'number' ? r.version : null,
    status: labelOf(REPORT_RUN_STATUS_LABELS, r.status),
    published: typeof r.publishedAt === 'string',
    publishedAt: str(r.publishedAt),
    aiDraft: r.aiDraft !== null && r.aiDraft !== undefined,
    delivery: state === 'delivering' || state === 'delivered' || state === 'failed' ? state : null,
    link: LINK.reportRun(definitionId, id),
  };
}

/** What each tool needs to be offered, and whose rows it reads (rule R5). */
export const reportToolMeta = {
  // A draft: offered without the permission to apply (see create.ts); the add-on is
  // needed for the route to exist at all.
  propose_report: { requires: { feature: 'stakeholder_reports' }, scope: 'own-org' },
  list_reports: { requires: { permission: 'reports:read', feature: 'stakeholder_reports' }, scope: 'own-org' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

const NameList = (max: number, each: number) => z.array(z.string().trim().min(1).max(each)).min(1).max(max);

export function reportTools(deps: AgentToolDeps): ToolSet {
  const { reporting, pipeline, profile, userId } = deps;
  /** A row with no org of its own (the route pinned it) is kept; one naming another org is not. */
  const notForeign = (r: Record<string, unknown>) => ownerOf(r.orgId, deps, { parent: false }) !== null;
  const hasFeature = (f: string) => profile.isSuperAdmin || (profile.features as readonly string[]).includes(f);

  /** The org's live definitions, own rows only. */
  const readDefinitions = () => settleRead(async () => asArray(asRecord(unwrap(await reporting.get(DEFINITIONS))).definitions)
    .map(asRecord).filter((d) => notForeign(d) && !d.deletedAt));

  return {
    propose_report: tool({
      description:
        'Draft a NEW stakeholder report definition for the user to review and create. It only creates: to change, pause or '
        + 'delete a report, explain and link the Reports page. Recipients must already be on the org\'s recipient list and '
        + 'confirmed (name them); scope names are pipelines or projects. The draft always has auto-send off and no AI summary. '
        + 'Never adds addresses, runs, publishes or shares a report.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(REPORT_DEFINITION_LIMITS.name).describe('The report\'s name'),
        template: z.enum(REPORT_TEMPLATE_IDS).describe('weekly_delivery, monthly_health or quarterly_review'),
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
          return declined('report', `"${noAddress(timezone).slice(0, 64)}" is not a timezone the report accepts. Use an IANA name such as Europe/Berlin, or omit it for the organization's default.`);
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
          recipients?.length ? settleRead(async () => asArray(asRecord(unwrap(await reporting.get(RECIPIENTS))).recipients).map(asRecord).filter(notForeign)) : null,
          scope.kind === 'projects'
            ? settleRead(async () => listPage(await pipeline.get(`/pipelines?limit=${PIPELINE_READ}&fields=orgId,pipelineName,project`), 'pipelines'))
            : null,
          readDefinitions(),
        ]);

        // A failed read declines only the part that needed it.
        if (recipientRead && !recipientRead.ok) {
          return declined('report', `Could not read the organization's report recipients, so the named recipients could not be checked: ${unavailableText(recipientRead.unavailable)}`);
        }
        if (pipelineRead && !pipelineRead.ok) {
          return declined('report', `Could not read the organization's pipelines, so the named projects could not be checked: ${unavailableText(pipelineRead.unavailable)}`);
        }

        const refusedFields: string[] = [];

        // Recipients: the org's existing, confirmed ones, by id, display name or address.
        const chosen: Array<{ id: string; name: string }> = [];
        if (recipientRead?.ok) {
          for (const asked of recipients ?? []) {
            const key = fold(asked);
            const byId = recipientRead.value.filter((r) => r.id === asked);
            const byName = byId.length ? byId : recipientRead.value.filter((r) => fold(r.displayName) === key || fold(r.email) === key);
            const shown = `recipients: "${noAddress(asked).slice(0, CAP.name)}"`;
            if (byName.length === 0) { refusedFields.push(`${shown} (not one of your organization's report recipients)`); continue; }
            if (byName.length > 1) { refusedFields.push(`${shown} (matches more than one recipient)`); continue; }
            const r = byName[0]!;
            const block = recipientBlock(r);
            if (block) { refusedFields.push(`${shown} (${block})`); continue; }
            const id = String(r.id);
            if (chosen.some((c) => c.id === id)) continue;
            const display = typeof r.displayName === 'string' && r.displayName.trim() ? asUntrusted(noAddress(r.displayName.trim()), CAP.name)! : 'Unnamed recipient';
            chosen.push({ id, name: display });
          }
        }

        // Projects: each name is a pipeline (mapped to its project) or a project, own org only.
        const projects: string[] = [];
        if (pipelineRead?.ok) {
          // The list also carries the parent's public pipelines and the platform's
          // samples; a report covers this org's own projects only.
          const own = pipelineRead.value.rows.filter(notForeign);
          for (const asked of names) {
            const key = fold(asked);
            const byPipeline = own.find((p) => fold(p.pipelineName) === key && typeof p.project === 'string' && p.project);
            const byProject = own.find((p) => fold(p.project) === key);
            const project = byPipeline ? String(byPipeline.project) : byProject ? String(byProject.project) : null;
            if (!project) { refusedFields.push(`scope: "${noAddress(asked).slice(0, CAP.name)}" (no pipeline or project of your organization by that name)`); continue; }
            if (!projects.includes(project)) projects.push(project);
          }
        }

        if (refusedFields.length > 0) {
          const why = refusedFields.some((f) => f.startsWith('recipients:'))
            ? 'Some named recipients cannot receive this report. Recipients must already be on the organization\'s list and confirmed; '
              + `add or confirm them on the Reports page (${LINK.reports}), then ask again.`
            : 'Some scope names match no pipeline or project of your organization.';
          return { ...declined('report', `${why} Refused: ${refusedFields.join('; ')}.`), refusedFields };
        }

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

        const byId = rows.filter((d) => d.id === report);
        const matches = byId.length ? byId : rows.filter((d) => fold(d.name) === fold(report));
        if (matches.length === 0) {
          return { unavailable: { kind: 'not_found', message: 'No report by that name or id in your organization.' } satisfies Unavailable, link: LINK.reports };
        }
        if (matches.length > 1) {
          return {
            ambiguous: true,
            message: 'More than one report has that name. Ask which one they mean.',
            matches: matches.slice(0, MAX_ROWS).map((d) => reportRow(d, userId)),
          };
        }

        const definition = matches[0]!;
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
  } satisfies Record<keyof typeof reportToolMeta, unknown>;
}
