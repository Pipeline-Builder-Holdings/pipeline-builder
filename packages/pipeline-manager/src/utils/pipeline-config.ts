// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared pipeline-config resolution used by both `synth` and `deploy` so the two
 * commands fetch, plugin-resolve, registry-bake, and template-preview identically.
 */

import type { ActiveStepExemption } from '@pipeline-builder/api-core';
import type { LookupToolchain, LookupWarning } from '@pipeline-builder/pipeline-core';
import type { PlatformReadClient } from './api-client.js';
import { printInfo, printWarning } from './output-utils.js';
import { resolvePluginsForProps } from './plugin-resolver.js';
import { bakePlatformRegistry } from './registry.js';
import { extractSingleResponse } from './response-utils.js';
import { assertOneRelease, resolveBootstrapImage } from './toolchain.js';
import type { Pipeline } from '../types/pipeline.js';

export interface FetchedPipeline {
  /** The raw pipeline record (id/org/project/flags) as returned by the platform. */
  readonly pipeline: Pipeline;
  /** props + pipelineId (+ orgId) + resolvedPlugins + resolvedBootstrap, with the registry pull-host baked in. */
  readonly propsWithIds: Record<string, unknown>;
  /** The resolved platform base URL the config was fetched against. */
  readonly baseUrl: string;
  /** Every graded lookup warning (already printed) — for the end-of-run summary. */
  readonly pluginWarnings: readonly LookupWarning[];
}

/**
 * Fetch a pipeline by id and build the synth/deploy props:
 *  - GET the pipeline and validate it has `props`,
 *  - assemble `propsWithIds` (props + pipelineId + orgId),
 *  - pre-resolve plugins so the template ships real CodeBuild image URIs
 *    (FATAL when any plugin does not resolve),
 *  - resolve the toolchain release's pipeline-bootstrap (FATAL on any
 *    failure, no fallback) with the same `toolchain.release` pin a managed cdk-synth
 *    reference sent, and check both halves are one release,
 *  - bake the registry pull-host from the platform URL (no-op when
 *    IMAGE_REGISTRY_PULL_HOST is set).
 */
export async function fetchPipelineProps(client: PlatformReadClient, pipelineId: string): Promise<FetchedPipeline> {
  const config = client.getConfig();
  const response = await client.get<Record<string, unknown>>(`${config.api.pipelineUrl}/${pipelineId}`);
  const pipeline = extractSingleResponse<Pipeline>(response, 'pipeline', 'props');
  if (!pipeline?.props) {
    throw new Error(`Failed to retrieve pipeline props for ID: ${pipelineId}`);
  }

  const propsWithIds: Record<string, unknown> = {
    ...(pipeline.props as Record<string, unknown>),
    ...(pipeline.orgId ? { orgId: pipeline.orgId } : {}),
    pipelineId: pipeline.id || pipelineId,
  };

  const pluginWarnings: LookupWarning[] = [];
  const managedToolchains: Record<string, LookupToolchain> = {};
  const resolvedPlugins = await resolvePluginsForProps(client, propsWithIds, pluginWarnings, managedToolchains);
  if (Object.keys(resolvedPlugins).length > 0) {
    propsWithIds.resolvedPlugins = resolvedPlugins;
    printInfo('Pre-resolved plugins', { count: Object.keys(resolvedPlugins).length });
  }
  const resolvedBootstrap = await resolveBootstrapImage(client, propsWithIds, pluginWarnings);
  assertOneRelease(resolvedBootstrap, managedToolchains);
  propsWithIds.resolvedBootstrap = resolvedBootstrap;
  printInfo('Toolchain release', { release: resolvedBootstrap.toolchain.releaseVersion, via: resolvedBootstrap.toolchain.resolvedVia });

  const stepExemptions = await fetchActiveStepExemptions(client, String(propsWithIds.pipelineId));
  if (stepExemptions.length > 0) {
    propsWithIds.stepExemptions = stepExemptions;
    for (const e of stepExemptions) {
      printWarning(`Step "${e.stepKey}" (${e.plugin}@${e.pluginVersion}) is EXEMPT until ${e.expiresAt}: its scan runs, but a failure will not stop this pipeline before then`, {
        exemption: e.id, requestedBy: e.requestedBy, approvedBy: e.approvedBy, approval: e.approval,
      });
    }
  }

  bakePlatformRegistry(propsWithIds, config.api.baseUrl);
  return { pipeline, propsWithIds, baseUrl: config.api.baseUrl, pluginWarnings };
}

/**
 * The pipeline's approved, unexpired scan-step exemptions
 * (`GET /pipelines/:id/step-exemptions?active=true`). FAILS CLOSED: any error
 * (platform unreachable, an older platform without the route, a malformed
 * answer) means no exemptions, so every security step blocks as usual — the
 * synth is never stopped by it, and never more permissive because of it.
 */
export async function fetchActiveStepExemptions(client: PlatformReadClient, pipelineId: string): Promise<ActiveStepExemption[]> {
  try {
    const config = client.getConfig();
    const response = await client.get<{ data?: { exemptions?: unknown } }>(`${config.api.pipelineUrl}/${encodeURIComponent(pipelineId)}/step-exemptions?active=true`);
    const list = (response as { data?: { exemptions?: unknown } })?.data?.exemptions;
    if (!Array.isArray(list)) return [];
    // An entry without the plugin identity it was granted for can't be matched
    // to the step it names (stage-builder applies one only while the step runs
    // that plugin, version and image), so it is dropped: the step blocks.
    return list.filter((e): e is ActiveStepExemption => !!e && typeof e === 'object'
      && typeof (e as ActiveStepExemption).stepKey === 'string'
      && typeof (e as ActiveStepExemption).pluginName === 'string'
      && typeof (e as ActiveStepExemption).pluginVersion === 'string'
      && ((e as ActiveStepExemption).pluginDigest === null || typeof (e as ActiveStepExemption).pluginDigest === 'string')
      && typeof (e as ActiveStepExemption).expiresAt === 'string'
      && Date.parse((e as ActiveStepExemption).expiresAt) > Date.now());
  } catch (err) {
    printWarning('Could not read scan-step exemptions; every security step blocks as usual', { error: (err as Error).message });
    return [];
  }
}

/**
 * Print `propsWithIds` as synth sees it (used by `synth --show-resolved` /
 * `deploy --show-resolved`): pipeline-core's `resolvePipelineProps` — the same
 * resolver PipelineBuilder runs at synth and the API's `?resolve=true` uses —
 * expands `project`, `vars.*` and metadata across `global` ←
 * `defaults.metadata` ← `synth.metadata`. Exits with code 1 when resolution
 * fails (unresolved reference or cycle).
 */
export async function printResolvedOrExit(propsWithIds: Record<string, unknown>): Promise<void> {
  const { resolvePipelineProps } = await import('@pipeline-builder/pipeline-core');
  let resolved: Record<string, unknown>;
  try {
    resolved = resolvePipelineProps(propsWithIds);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  console.log(JSON.stringify(resolved, null, 2));
}
