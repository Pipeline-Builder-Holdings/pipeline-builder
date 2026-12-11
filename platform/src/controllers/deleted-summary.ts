// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GET /organization/deleted-summary — the caller's org's "recently deleted"
 * counts across every service (see services/deleted-summary.ts).
 *
 * Any signed-in member of an org may ask; what they get back is filtered per
 * resource by the permission that resource's own list-deleted route demands, so
 * a member holding none of them gets an empty list, not a 403.
 */

import { isSystemAdmin, sendSuccess } from '@pipeline-builder/api-core';
import { canManageOrgScope, requireOrgMembership, withController } from '../helpers/controller-helper.js';
import { buildDeletedSummary } from '../services/deleted-summary.js';

export const getDeletedSummary = withController('Get deleted summary', async (req, res) => {
  const orgId = requireOrgMembership(req, res);
  if (!orgId) return;

  const summary = await buildDeletedSummary({
    orgId,
    // requireAuth admitted the request on this header, so it is present; the
    // sources authorize the same credential themselves.
    authorization: req.headers.authorization ?? '',
    permissions: req.user!.permissions,
    isSuperAdmin: isSystemAdmin(req),
    canManageTeams: () => canManageOrgScope(req, orgId),
  });

  // Per-caller, per-permission counts of tombstones that change with every
  // delete/restore: never served from a cache.
  res.setHeader('Cache-Control', 'private, no-store');
  sendSuccess(res, 200, summary);
});
