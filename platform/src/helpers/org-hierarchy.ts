// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Org → team hierarchy resolvers for the platform service.
 *
 * The cycle-safe, depth-capped traversal lives in api-core
 * ({@link resolveOrgLineageWith} / {@link isAncestorOrgWith} /
 * {@link expandOrgScopeWith}); this module only supplies the platform's own
 * Mongoose query callbacks. The platform `Organization._id` is a plain ObjectId,
 * so id lookups cast 24-hex strings to ObjectId via the shared {@link toOrgId}
 * (a route param / stored string vs. an ObjectId both match the same doc).
 *
 * For a flat org (no `parentOrgId`, no teams nested under it) `resolveOrgLineage`
 * returns `{ rootOrgId: self }` and `expandOrgScope` returns `[self]`; once teams
 * are created (org → team hierarchy) these traverse the parent ↔ team links.
 *
 * LIVE vs. ALL: the downward walk ({@link expandOrgScope}) is the LIVE scope — a
 * soft-deleted team (`deletedAt` set, inside its retention window) is excluded,
 * so rollups, team lists, pooled seats and tier/entitlement propagation stop
 * seeing it the moment it is deleted. The upward walk ({@link resolveOrgLineage}
 * / {@link isAncestorOrg}) deliberately does NOT filter: authorization over a
 * deleted team (restore, export) resolves through its parent exactly as it did
 * while it was live, and the purge sweep addresses orgs by id, never via this
 * walk. A structural check that must also see deleted children (moving an
 * org that has teams) queries `parentOrgId` itself, inside its transaction
 * (services/org-hierarchy-service.ts).
 */

import {
  type OrgLineage,
  createMongoOrgHierarchy,
  resolveOrgLineageWith,
  isAncestorOrgWith,
  expandOrgScopeWith,
  normalizeOrgId,
} from '@pipeline-builder/api-core';
import { toOrgId } from './org-id.js';
import { Organization } from '../models/index.js';

export type { OrgLineage };

/** Parent + live-children lookups over the platform `organizations` model. The
 *  upward lookup resolves soft-deleted orgs like live ones; the downward one
 *  returns live teams only. */
const { getParentOrgId, getChildOrgIds } = createMongoOrgHierarchy(Organization, toOrgId);

export { getParentOrgId };

/** Walk `parentOrgId` up: direct parent (if any) + root of the ancestry chain. */
export function resolveOrgLineage(orgId: string): Promise<OrgLineage> {
  return resolveOrgLineageWith(orgId, getParentOrgId);
}

/** Canonical spelling of an org id (ObjectId hex is case-insensitive). */
function canonical(orgId: string): string {
  return normalizeOrgId(orgId) ?? orgId;
}

/**
 * True when `ancestorOrgId` is an ancestor of `candidateOrgId` (effective RBAC).
 * Compared in canonical form: the walk matches ids as strings, and a re-cased
 * id (from a URL or a body) must neither miss a real ancestor nor let an org
 * read as its own ancestor.
 */
export function isAncestorOrg(ancestorOrgId: string, candidateOrgId: string): Promise<boolean> {
  return isAncestorOrgWith(canonical(ancestorOrgId), canonical(candidateOrgId), async (orgId) => {
    const parent = await getParentOrgId(orgId);
    return parent === undefined ? undefined : canonical(parent);
  });
}

/** Expand `orgId` to `[self, ...live descendants]` (visibility / analytics
 *  rollups, pooled seats, propagation). Soft-deleted teams are excluded. */
export function expandOrgScope(orgId: string): Promise<string[]> {
  return expandOrgScopeWith(orgId, getChildOrgIds);
}

/** An org's display name, or undefined when it doesn't resolve. Soft-deleted
 *  orgs still resolve — a label is not an authorization decision. */
export async function getOrgName(orgId: string | undefined | null): Promise<string | undefined> {
  if (!orgId) return undefined;
  const org = await Organization.findById(toOrgId(String(orgId))).select('name').lean();
  return (org as { name?: string } | null)?.name ?? undefined;
}
