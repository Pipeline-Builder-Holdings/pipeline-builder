// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CodeBuild reads the runner's job actions share (deploy / undeploy and
 * self-upgrade): a job is one build of the stack's own project, identified by
 * the request id in its environment. Lambda-safe: only `@aws-sdk/*`.
 */

import { BatchGetBuildsCommand, ListBuildsForProjectCommand } from '@aws-sdk/client-codebuild';
import type { Sender } from './pipeline-tag.js';

/** The fields of a CodeBuild build a job action reads. */
export interface JobBuild {
  id?: string;
  projectName?: string;
  buildStatus?: string;
  environment?: { environmentVariables?: Array<{ name?: string; value?: string }> };
  exportedEnvironmentVariables?: Array<{ name?: string; value?: string }>;
  phases?: Array<{ phaseType?: string; phaseStatus?: string }>;
}

/** An AWS SDK error's `name`, or ''. */
export const errName = (err: unknown): string => String((err as { name?: string })?.name ?? '');
/** A build's environment variable, as started. */
export const envOf = (b: JobBuild, name: string): string | undefined => b.environment?.environmentVariables?.find((v) => v.name === name)?.value;
/** A variable the build exported. */
export const exportedOf = (b: JobBuild, name: string): string | undefined => b.exportedEnvironmentVariables?.find((v) => v.name === name)?.value;

/** CodeBuild's BatchGetBuilds / ListBuildsForProject page size. */
const BUILDS_PAGE = 100;

/**
 * The project's newest builds, any state. One page (100, newest first) covers
 * every build a live request can have started: the projects' concurrent-build
 * limits are at most 20 and a request lives 10 minutes.
 */
export async function recentBuilds(codebuild: Sender, projectName: string): Promise<JobBuild[]> {
  const listed = await codebuild.send(new ListBuildsForProjectCommand({ projectName, sortOrder: 'DESCENDING' })) as { ids?: string[] };
  const ids = (listed.ids ?? []).slice(0, BUILDS_PAGE);
  if (ids.length === 0) return [];
  const got = await codebuild.send(new BatchGetBuildsCommand({ ids })) as { builds?: JobBuild[] };
  return got.builds ?? [];
}

/**
 * The claimed build, when it is one of `projectName`'s: 'refused' for another
 * project's (a build id is `<project>:<uuid>`, so refused before any call),
 * 'not-found' when CodeBuild does not know it.
 */
export async function projectBuild(codebuild: Sender, projectName: string, buildId: string): Promise<JobBuild | 'refused' | 'not-found'> {
  if (!buildId.startsWith(`${projectName}:`)) return 'refused';
  const got = await codebuild.send(new BatchGetBuildsCommand({ ids: [buildId] })) as { builds?: JobBuild[] };
  const b = (got.builds ?? []).find((x) => x.id === buildId);
  if (!b) return 'not-found';
  return b.projectName === projectName ? b : 'refused';
}

/** The job never ran: the build failed bringing up its image (pull, credential or network). */
export const provisioningFailed = (b: JobBuild): boolean =>
  !!b.phases?.some((p) => p.phaseType === 'PROVISIONING' && p.phaseStatus === 'FAILED');
