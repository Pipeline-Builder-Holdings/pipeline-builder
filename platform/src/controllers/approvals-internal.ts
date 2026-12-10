// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GET /internal/approvals/:orgId/context — the counts behind the sole-member
 * approval rule (pipeline's scan-step exemptions; caller: pipeline only).
 *
 * Seats pool at the account ROOT, so the answer is the root's: its seat limit,
 * the seats in use across the root and its teams (distinct active members plus
 * pending invitations — the count the seat cap itself enforces), and how many
 * teams it has. Counts only, never who. 404 for an unknown org.
 */

import { PLATFORM_INTERNAL, contractErrorMessage, parseContractParams, sendError, sendSuccess } from '@pipeline-builder/api-core';
import { withController } from '../helpers/controller-helper.js';
import { expandOrgScope, resolveOrgLineage } from '../helpers/org-hierarchy.js';
import { toOrgId } from '../helpers/org-id.js';
import { seatsUsedAcross } from '../helpers/seats.js';
import { Organization } from '../models/index.js';

const { orgApprovalContext: CONTRACT } = PLATFORM_INTERNAL;

export const getOrgApprovalContextInternal = withController('Org approval context (internal)', async (req, res) => {
  const params = parseContractParams(CONTRACT, req);
  if (!params.ok) return sendError(res, 400, contractErrorMessage(params));
  const org = await Organization.findById(toOrgId(params.value.orgId)).select('_id').lean();
  if (!org) return sendError(res, 404, 'Organization not found');
  const { rootOrgId } = await resolveOrgLineage(params.value.orgId);
  const root = await Organization.findById(toOrgId(rootOrgId)).select('quotas.seats').lean() as { quotas?: { seats?: number } } | null;
  const scope = await expandOrgScope(rootOrgId);
  return sendSuccess(res, 200, {
    seatLimit: root?.quotas?.seats ?? -1,
    seatsUsed: await seatsUsedAcross(scope),
    teams: Math.max(0, scope.length - 1),
  });
});
