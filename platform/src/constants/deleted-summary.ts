// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The "recently deleted" summary's resources and the permission each one is
 * gated on (services/deleted-summary.ts). Kept free of config so the route can
 * declare its `dynamicAuthz` permissions without loading the service graph.
 *
 * Each permission is the SAME one that resource's own list-deleted route
 * requires — read off `frontend/src/generated/route-table/<service>.json`, not
 * chosen here.
 */

import type { Permission } from '@pipeline-builder/api-core';

/** Every resource the summary can report, in response order. */
export const DELETED_SUMMARY_RESOURCES = [
  'pipeline', 'template', 'plugin', 'compliance-rule', 'compliance-policy',
  'message', 'dashboard', 'alert-rule', 'alert-destination', 'team',
] as const;
export type DeletedSummaryResource = typeof DELETED_SUMMARY_RESOURCES[number];

/** The permission each resource's list-deleted route requires. */
export const DELETED_SUMMARY_RESOURCE_PERMISSION: Readonly<Record<DeletedSummaryResource, Permission>> = {
  'pipeline': 'pipelines:read',
  'template': 'templates:read',
  'plugin': 'plugins:read',
  'compliance-rule': 'compliance:read',
  'compliance-policy': 'compliance:read',
  'message': 'messages:read',
  'dashboard': 'dashboards:read',
  'alert-rule': 'observability:read',
  'alert-destination': 'observability:read',
  // GET /organization/:id/teams/deleted
  'team': 'org_settings:write',
};

/** Every permission the summary consults (the route's `dynamicAuthz` declaration). */
export const DELETED_SUMMARY_PERMISSIONS: readonly Permission[] = [...new Set(Object.values(DELETED_SUMMARY_RESOURCE_PERMISSION))];
