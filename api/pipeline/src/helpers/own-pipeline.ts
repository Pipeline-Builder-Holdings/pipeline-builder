// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { pipelineService } from '../services/pipeline-service.js';

/**
 * The pipeline only when `orgId` OWNS it, else null.
 *
 * `findById` applies the READ ladder, which also returns other orgs' public
 * pipelines and the system samples. A write keyed by the pipeline alone — a
 * security-report slot (pipeline, tool, stage), a step exemption — made for a
 * pipeline another org owns would claim that org's row under the caller's org,
 * and the owner's next write would collide with a row its tenant scope cannot
 * update. Anything not owned answers 404, like an unknown id.
 */
export async function findOwnPipeline(id: string, orgId: string) {
  const pipeline = await pipelineService.findById(id, orgId);
  return pipeline && pipeline.orgId.toLowerCase() === orgId.toLowerCase() ? pipeline : null;
}
