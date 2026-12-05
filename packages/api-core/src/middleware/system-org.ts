// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The system tenant's well-known identity.
 */

/**
 * The system tenant's canonical org **id** — a fixed, well-known ObjectId (NOT
 * the string 'system'). The single value every service resolves the system
 * tenant through. The system org's human identifier stays the slug/name
 * 'system' (see {@link SYSTEM_ORG_SLUG}); only its `_id` is this ObjectId.
 *
 * NOT ENV-OVERRIDABLE: `postgres-init.sql` hardcodes this literal as the
 * DEFAULT on the org-scoped columns and seeds its rows with it, so an override
 * would move the application's idea of the system org while the database's
 * stayed put. An alternate install changes the DDL and this constant together.
 */
export const SYSTEM_ORG_ID = '000000000000000000000001';

/** The system org's well-known slug/name (the human identifier; its `_id` is {@link SYSTEM_ORG_ID}). */
export const SYSTEM_ORG_SLUG = 'system';

/**
 * Check if an org **id** is the system org's ({@link SYSTEM_ORG_ID}). Use this
 * instead of comparing directly.
 *
 * IDs ONLY — never an org NAME: a name is a display string another org can
 * carry (or be renamed to), so matching on it would treat any tenant called
 * "system" as the system tenant.
 *
 * @param orgId - The org id to test.
 */
export function isSystemOrgId(orgId?: string): boolean {
  return orgId?.trim().toLowerCase() === SYSTEM_ORG_ID;
}

