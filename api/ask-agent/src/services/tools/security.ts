// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline's security, as the pipeline page's Security panel shows it:
 * `inspect_pipeline_security`. Two GETs on the caller's own token, in parallel:
 *
 *  - plugin `GET /plugins/pipelines/:pipelineId/security` (pipelines:read):
 *    per step, the plugin version it resolves to, its scan state, its grade and
 *    the open exposures (with any acceptance). Side-effect reviewed: its
 *    helpers (`pipelineSecurity`, `pipelineStepLookups`, `pipelineExposures`,
 *    `assessVersionVulns`, the build-image view) only SELECT; triage and the
 *    runtime check, which write, are separate POSTs this tool never sends.
 *  - pipeline `GET /pipelines/:id/security-reports` (pipelines:read): the
 *    reports the pipeline's own scan steps uploaded (counts per tool and stage,
 *    latest upload). Read-only; upload and delete are the POST/DELETE.
 *
 * Scope: own-org. The plugin route answers 404 for a pipeline the caller's org
 * does not own; the reports route reads any pipeline the org can see (a shared
 * or sample one too) but only the reports the CALLER's org uploaded. An
 * uploaded report row of another org is still dropped, whoever asks (R6).
 *
 * Shaping (R3/R6): allowlists only. No person (`triagedBy`, `submittedBy`), no
 * digest, purl or image path. Text someone else wrote — an acceptance reason,
 * a package name from an uploaded report, a warning — goes through `asUntrusted`.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import type { AskToolName } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { ResourceId } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, pickFields, settleRead, unwrap } from '../tool-helpers.js';
import { CAP, LINK, lookupWarnings, MAX_ROWS, ownerOf } from './shapes.js';

export const securityToolMeta = {
  inspect_pipeline_security: { requires: { permission: 'pipelines:read' }, scope: 'own-org' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

/** How many findings of one exposure or one uploaded report are named (the rest are counted). */
const TOP_FINDINGS = 3;
/** How many fixed-in versions of one finding are named. */
const FIXED_IN = 3;
/** How many warnings of one step (or of the build image) are relayed. */
const STEP_WARNINGS = 5;

const enc = encodeURIComponent;

/** Both legs answered 404 (rule R2: said in our words, never "it does not exist"). */
const NOT_VISIBLE = 'No pipeline with this id is visible to you: it may not exist, may belong to another organization, '
  + 'or may be another member\'s private pipeline.';

/** The plugin security view answered 404 while the pipeline itself was readable. */
const SECURITY_VIEW_SCOPE = 'The plugin security view is shown only for your organization\'s own pipelines, and for a '
  + 'private pipeline only to its author; this pipeline exists but its view is not visible to you.';

/** A version's scan facts, as the security view returns them. */
const SCAN_FIELDS = ['flagged', 'kev', 'criticalFixable', 'highFixable', 'critical', 'high', 'scannedAt', 'stale', 'unscanned'] as const;
/** An uploaded report's severity counts. */
const COUNT_FIELDS = ['critical', 'high', 'medium', 'low', 'kev', 'criticalFixable', 'highFixable'] as const;

/** One finding, named: its id, severity, package and the first versions that fix it. */
function finding(f: Record<string, unknown>) {
  return {
    id: asUntrusted(f.id, CAP.name),
    severity: typeof f.severity === 'string' ? f.severity.slice(0, CAP.typeName) : null,
    packageName: asUntrusted(f.packageName, CAP.name),
    packageVersion: asUntrusted(f.packageVersion, CAP.name),
    fixedIn: asArray(f.fixedIn).slice(0, FIXED_IN).map((v) => asUntrusted(v, CAP.name)),
  };
}

/** One open exposure of a step: counts, triage and acceptance — never who triaged it. */
function exposure(e: Record<string, unknown>) {
  const acceptance = e.acceptance ? pickFields(e.acceptance, ['active', 'until', 'kev']) : null;
  return {
    plugin: asUntrusted(e.plugin, CAP.name),
    version: asUntrusted(e.version, CAP.name),
    ...pickFields(e, ['source', 'criticalCount', 'highCount', 'findingCount', 'triageState', 'flaggedAt', 'fixedAt']),
    acceptance,
    triageReason: asUntrusted(e.triageReason, CAP.note),
    topFindings: asArray(e.topFindings).slice(0, TOP_FINDINGS).map((f) => finding(asRecord(f))),
  };
}

/** A version's scan state, current warnings and open exposures — the part a step and the build image share. */
function vulnerabilityState(v: Record<string, unknown>) {
  return {
    scan: v.scan ? pickFields(v.scan, SCAN_FIELDS) : null,
    warnings: lookupWarnings(v.currentWarnings, () => true).slice(0, STEP_WARNINGS),
    exposures: asArray(v.exposures).slice(0, MAX_ROWS).map((e) => exposure(asRecord(e))),
  };
}

/** One step of the security view. */
function step(s: Record<string, unknown>) {
  return {
    stepKey: asUntrusted(s.stepKey, CAP.stepKey),
    plugin: asUntrusted(s.plugin, CAP.name),
    declaredVersion: asUntrusted(s.declaredVersion, CAP.name),
    version: asUntrusted(s.version, CAP.name),
    ...pickFields(s, ['severity', 'withinPolicy', 'catalogState']),
    ...vulnerabilityState(s),
  };
}

/** The pipeline's build image (the toolchain release its deploy runs on), graded like a step. */
function buildImage(b: unknown) {
  if (!b || typeof b !== 'object') return null;
  const rec = asRecord(b);
  const def = asRecord(rec.effectiveDefault).releaseVersion;
  return {
    ...pickFields(rec, ['releaseVersion', 'severity', 'catalogState', 'behindDefault', 'toolchainUnmanaged']),
    ...(typeof def === 'string' ? { defaultReleaseVersion: def } : {}),
    ...vulnerabilityState(rec),
  };
}

/** The severities an uploaded report's findings are NAMED at, worst first (the rest are only counted). */
const NAMED_SEVERITIES = ['critical', 'high'] as const;

/** One uploaded report: its tool and stage, counts, when, and its worst findings by name (Critical before High). */
function uploadedReport(r: Record<string, unknown>) {
  const findings = asArray(r.findings).map(asRecord);
  const worst = NAMED_SEVERITIES.flatMap((sev) => findings.filter((f) => f.severity === sev));
  return {
    tool: asUntrusted(r.tool, CAP.name),
    stage: asUntrusted(r.stage, CAP.name),
    ...pickFields(r, ['format', 'truncated', 'createdAt']),
    counts: pickFields(r.counts, COUNT_FIELDS),
    topFindings: worst.slice(0, TOP_FINDINGS).map(finding),
  };
}

export function securityTools(deps: AgentToolDeps): ToolSet {
  const { plugin, pipeline } = deps;
  return {
    inspect_pipeline_security: tool({
      description:
        'Read one pipeline\'s security: per step, the plugin version it runs, its scan state and grade, and open '
        + 'vulnerability exposures with their triage (accepted until when, false positive); the build image\'s release, '
        + 'scan and exposures; '
        + 'and the security reports the pipeline\'s scan steps uploaded (counts by severity, per tool and stage, latest '
        + 'upload). Use it for "is pipeline X secure?", "which steps run a vulnerable image?", "what did our Trivy upload '
        + 'find?". Read-only.',
      inputSchema: z.object({
        pipelineId: ResourceId.describe('The pipeline id (from list_pipelines)'),
      }),
      execute: async ({ pipelineId }) => {
        const [security, reports] = await Promise.all([
          settleRead(async () => unwrap<unknown>(await plugin.get(`/plugins/pipelines/${enc(pipelineId)}/security`))),
          settleRead(async () => unwrap<unknown>(await pipeline.get(`/pipelines/${enc(pipelineId)}/security-reports`))),
        ]);

        // A 404 from both legs: no pipeline with this id is visible to the caller.
        if (!security.ok && !reports.ok && security.unavailable.kind === 'not_found' && reports.unavailable.kind === 'not_found') {
          return { pipelineId, unavailable: reports.unavailable, note: NOT_VISIBLE };
        }

        let plugins: unknown;
        if (security.ok) {
          const body = asRecord(security.value);
          const steps = asArray(body.steps).map(asRecord);
          plugins = {
            severity: body.severity ?? null,
            steps: steps.slice(0, MAX_ROWS).map(step),
            hasMore: steps.length > MAX_ROWS,
            buildImage: buildImage(body.buildImage),
          };
        } else if (security.unavailable.kind === 'not_found') {
          // The pipeline read answered, so it exists: the view is just not this caller's to see.
          plugins = { notVisible: true, note: SECURITY_VIEW_SCOPE };
        } else {
          plugins = { unavailable: security.unavailable };
        }

        let uploadedReports: unknown;
        if (reports.ok) {
          const body = asRecord(reports.value);
          const rows = asArray(body.reports).map(asRecord).filter((r) => ownerOf(r.orgId, deps, { parent: false }) !== null);
          uploadedReports = {
            counts: pickFields(body.counts, COUNT_FIELDS),
            latestAt: body.latestAt ?? null,
            reports: rows.slice(0, MAX_ROWS).map(uploadedReport),
            hasMore: rows.length > MAX_ROWS,
          };
        } else {
          uploadedReports = { unavailable: reports.unavailable };
        }

        return { pipelineId, plugins, uploadedReports, link: LINK.pipeline(pipelineId) };
      },
    }),
  } satisfies Record<keyof typeof securityToolMeta, unknown>;
}
