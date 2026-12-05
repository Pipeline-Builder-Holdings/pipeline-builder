// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { pluginService, type Plugin } from '../services/plugin-service.js';

/** Whether `row` belongs to `orgId` (org ids compared case-insensitively). */
export function isOwnRow(row: { orgId: string }, orgId: string): boolean {
  return row.orgId.toLowerCase() === orgId.toLowerCase();
}

/**
 * The caller's OWN live plugin version by id, or null.
 *
 * `findById` answers what the caller can READ: another org's `public` version
 * and (for a team) the parent org's shared one included. A single-row write
 * route must treat those as missing (404), before any write-side work — the
 * service pins every write to the caller's org anyway, but the checks before it
 * (the delete's in-use read across every org's pipelines and its notices to
 * their owners, the frozen / listed reads, the compliance re-check, the
 * visibility ladder's 403) would otherwise run on, and describe, another org's
 * resource.
 */
export async function findOwnPlugin(id: string, orgId: string): Promise<Plugin | null> {
  const row = await pluginService.findById(id, orgId);
  return row && isOwnRow(row, orgId) ? row : null;
}
