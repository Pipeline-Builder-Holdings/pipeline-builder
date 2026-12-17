// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Deploy and connector state: `inspect_pipeline_deploy`. GETs only, on the
 * caller's own token, all on the pipeline service (pipelines:read):
 *
 *  - one pipeline: `GET /pipelines/:id` (its name and deploy registration),
 *    `GET /pipelines/:pipelineId/deploys/latest` (its most recent deploy; 404
 *    "No deploy yet" is an ANSWER, `notDeployed`) and
 *    `GET /pipelines/:pipelineId/runner-link` (the account connector it deploys
 *    through; 404 "not registered" is an answer too), in parallel. Side-effect
 *    reviewed: `readDeploy` and the link read only SELECT; the connector probe
 *    is the separate, audited `POST …/runner-link/refresh`, never sent.
 *  - no pipeline: `GET /pipelines/registry` — the org's deployed pipelines.
 *    `?orgId=` is NEVER sent (it widens a superadmin's read to another org),
 *    and a row of another org is dropped whoever asks (R6).
 *
 * Shaping (R3): no runner, request or build id, no AWS account, no log hint,
 * no other org's name; a connector appears by its label.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import type { AskToolName } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { ResourceId } from '../tool-deps.js';
import { asRecord, asUntrusted, listPage, pickFields, settleRead, unwrap } from '../tool-helpers.js';
import { CAP, LINK, MAX_ROWS, ownerOf } from './shapes.js';

export const deployToolMeta = {
  inspect_pipeline_deploy: { requires: { permission: 'pipelines:read' }, scope: 'own-org' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

const enc = encodeURIComponent;

/** A leg whose 404 is an answer (`absent`), any other failure a structured `unavailable`. */
function legOr(leg: Awaited<ReturnType<typeof settleRead<unknown>>>, absent: Record<string, true>, shape: (v: Record<string, unknown>) => unknown): unknown {
  if (leg.ok) return shape(asRecord(unwrap(leg.value)));
  return leg.unavailable.kind === 'not_found' ? absent : { unavailable: leg.unavailable };
}

/**
 * A pipeline's deploy registration (`GET /pipelines/:id`'s `registration`), by
 * allowlist: no stack name, and an identity mismatch only as a flag (rule R3).
 * `inspect_pipeline` returns the same shape.
 */
export function registrationOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const r = asRecord(value);
  return { ...pickFields(r, ['registered', 'lastDeployed', 'region', 'hasEvents']), identityMismatch: !!r.identityMismatch };
}

/** The latest deploy, by allowlist: status, stage, region, the failure's CODE and class, times, the connector's label. */
function deploy(d: Record<string, unknown>) {
  return {
    ...pickFields(d, ['status', 'stage', 'region']),
    errorCode: d.errorCode === null || d.errorCode === undefined ? null : asUntrusted(d.errorCode, CAP.name),
    ...pickFields(d, ['failureClass', 'retryable', 'requestedAt', 'acceptedAt', 'finishedAt']),
    connector: asUntrusted(d.runnerLabel || null, CAP.name),
    link: LINK.deployments,
  };
}

/** The connector link: its status, when checked, and the connector by label and health. */
function connectorLink(l: Record<string, unknown>) {
  const runner = l.runner && typeof l.runner === 'object' ? asRecord(l.runner) : null;
  return {
    ...pickFields(l, ['status', 'checkedAt', 'deliveriesPaused']),
    runner: runner ? { label: asUntrusted(runner.label, CAP.name), ...pickFields(runner, ['health', 'lastDeliveryAt', 'isOwn']) } : null,
    link: LINK.connectors,
  };
}

export function deployTools(deps: AgentToolDeps): ToolSet {
  const { pipeline } = deps;
  /** Whether a row is outside the caller's org (a row with no org is the service's own scoping). */
  const foreign = (orgId: unknown) => ownerOf(orgId, deps, { parent: false }) === null;

  return {
    inspect_pipeline_deploy: tool({
      description:
        'Read deploy and account-connector state. With a pipelineId: whether it is registered and deployed, its latest '
        + 'deploy (status, stage, region, the failure code), and the connector it deploys through (linked or not, its '
        + 'health, last delivery). Without one: the organization\'s deployed pipelines with region, last deploy and '
        + 'connector. Use it for "is pipeline X deployed?", "did the last deploy succeed?", "is our connector online?", '
        + '"which pipelines are deployed where?". Read-only.',
      inputSchema: z.object({
        pipelineId: ResourceId.optional().describe('One pipeline id (from list_pipelines); omit to list the deployed pipelines'),
      }),
      execute: async ({ pipelineId }) => {
        if (pipelineId === undefined) {
          const read = await settleRead(async () => pipeline.get(`/pipelines/registry?limit=${MAX_ROWS}`));
          if (!read.ok) return { unavailable: read.unavailable };
          const page = listPage(read.value, 'registry');
          // One page of MAX_ROWS, so `hasMore` is the route's own.
          return {
            deployed: page.rows.filter((r) => !foreign(r.orgId)).slice(0, MAX_ROWS).map((r) => ({
              pipelineId: typeof r.pipelineId === 'string' ? r.pipelineId : null,
              pipelineName: asUntrusted(r.pipelineName, CAP.name),
              ...pickFields(r, ['region', 'lastDeployed']),
              identityMismatch: !!r.identityMismatch,
              connector: asUntrusted(asRecord(r.runner).label ?? null, CAP.name),
              link: LINK.pipeline(r.pipelineId),
            })),
            hasMore: page.hasMore,
            link: LINK.deployments,
          };
        }

        const id = enc(pipelineId);
        const [record, latest, link] = await Promise.all([
          settleRead(async () => pipeline.get(`/pipelines/${id}`)),
          settleRead(async () => pipeline.get(`/pipelines/${id}/deploys/latest`)),
          settleRead(async () => pipeline.get(`/pipelines/${id}/runner-link`)),
        ]);
        if (!record.ok) return { pipelineId, unavailable: record.unavailable };
        const body = asRecord(unwrap(record.value));
        const doc = asRecord(body.pipeline);
        // A pipeline the org can READ but does not own (a parent's shared one, a
        // sample): it is never deployed from this org, and its record is not ours to show.
        if (foreign(doc.orgId)) {
          return { pipelineId, ownPipeline: false, note: 'This pipeline belongs to another organization (shared or a sample): only your own pipelines are deployed from here.' };
        }
        return {
          pipelineId,
          pipelineName: asUntrusted(doc.pipelineName ?? null, CAP.name),
          registration: registrationOf(body.registration),
          latestDeploy: legOr(latest, { notDeployed: true }, deploy),
          connector: legOr(link, { notRegistered: true }, connectorLink),
          link: LINK.pipeline(pipelineId),
        };
      },
    }),
  } satisfies Record<keyof typeof deployToolMeta, unknown>;
}
