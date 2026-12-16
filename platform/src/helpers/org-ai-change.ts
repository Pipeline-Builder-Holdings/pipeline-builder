// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tell every AI service that an org's AI configuration changed, so a cleared
 * (perhaps leaked) key or a switch turned off takes effect on the next request
 * instead of when each replica's cache expires (`ORG_AI_ACCESS_TTL_MS`,
 * `ORG_AI_KEY_TTL_MS`).
 *
 * Bumps api-core's `orgai:v:<orgId>` for the org AND every team under it: teams
 * inherit the switch and the keys (services/organization-ai-config.ts), and each
 * service caches per team id. Best-effort, like `publishAccessKeyRevocation`:
 * never throws; without Redis the caches fall back to their TTL.
 */

import { createLogger, errorMessage, publishOrgAIChange } from '@pipeline-builder/api-core';
import { expandOrgScope } from './org-hierarchy.js';
import { getRedisClient } from '../utils/redis-client.js';

const logger = createLogger('org-ai-change');

/** Publish an AI-config change of `orgId` (and its subtree). Returns whether it landed everywhere. */
export async function publishOrgAIConfigChange(orgId: string): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    if (!redis) return false;
    const scope = await expandOrgScope(orgId);
    const ids = [...new Set([orgId, ...scope.map(String)])];
    return await publishOrgAIChange(redis, ids);
  } catch (err) {
    logger.warn('Org AI change publish failed (AI services fall back to their cache TTL)', { orgId, error: errorMessage(err) });
    return false;
  }
}
