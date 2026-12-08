// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  ErrorCode, RULE_SCOPES, RULE_SEVERITIES, RULE_TARGETS,
  sendSuccess, sendPaginatedNested, sendEntityNotFound, sendBadRequest, parsePaginationParams, requirePermission, validateQuery,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { z } from 'zod';
import { withInheritedSource } from '../helpers/inherited-source.js';
import { uuidParam } from '../helpers/uuid-param.js';
import { complianceRuleService } from '../services/compliance-rule-service.js';

/**
 * Rule reads require `compliance:read` (in the member bundle). Gated PER ROUTE:
 * the composite `/compliance/rules` router mounts these reads ahead of its
 * `compliance:write` gate, so a `router.use(...)` here would also run for the
 * mutation routers mounted after it.
 */
const requireComplianceRead = requirePermission('compliance:read');

/**
 * The list filters, validated like every other list query: they reach SQL, so
 * a malformed `policyId` (a uuid column — Postgres threw, a 500) or an
 * off-vocabulary target/severity/scope (silently matched nothing) 400s, and a
 * repeated `?name=a&name=b` (an array) never reaches the query builder.
 */
const RuleListQuerySchema = z.object({
  name: z.string().max(255).optional(),
  policyId: z.string().uuid().optional(),
  target: z.enum(RULE_TARGETS).optional(),
  severity: z.enum(RULE_SEVERITIES).optional(),
  scope: z.enum(RULE_SCOPES).optional(),
  tag: z.string().max(255).optional(),
});

/**
 * Stamp `policyInactive: true` on rules grouped under a deactivated policy.
 * Such a rule keeps its own `isActive` but is not enforced (see
 * `findActiveByOrgAndTarget`), so a list showing it as "Active" would claim
 * enforcement that is not happening.
 */
async function withPolicyState<T extends { policyId?: string | null }>(rules: T[]): Promise<Array<T & { policyInactive?: true }>> {
  const inactive = await complianceRuleService.inactivePolicyIds(rules.map((r) => r.policyId));
  if (inactive.size === 0) return rules;
  return rules.map((r) => (r.policyId && inactive.has(r.policyId) ? { ...r, policyInactive: true as const } : r));
}

export function createReadRuleRoutes(): Router {
  const router = Router();

  // GET / — list rules with pagination and filters
  router.get('/', requireComplianceRead, withRoute(async ({ req, res, ctx, orgId }) => {
    const { limit, offset, sortBy, sortOrder } = parsePaginationParams(req.query);
    const r = validateQuery(req, RuleListQuerySchema);
    if (!r.ok) return sendBadRequest(res, r.error, ErrorCode.VALIDATION_ERROR);
    const filter = r.value;

    // A team also SEES its parent's `propagateToChildren` rules here, exactly as
    // `/enforced` and upload-time validation do — they bind the team, so hiding
    // them from the rule list made a failing build unexplainable. They come back
    // labelled with their source org (name, not id) and are read-only: the
    // update/delete routes refuse a team's attempt with a 403.
    const parentOrgId = req.user?.parentOrganizationId;
    // `includeTotal`: CrudService's COUNT is opt-in, and without it `pagination.total`
    // is absent — the Overview's "Active rules" card and the Rules tab pager both
    // read it ("Could not count the rules"). A per-org rule set is small.
    const result = await complianceRuleService.findPaginated(
      filter, orgId, { limit, offset, sortBy: sortBy || 'priority', sortOrder: sortOrder || 'desc', includeTotal: true }, parentOrgId,
    );
    const rules = await withPolicyState(await withInheritedSource(result.data, parentOrgId));

    ctx.log('COMPLETED', 'Listed compliance rules', { count: rules.length });
    return sendPaginatedNested(res, 'rules', rules, {
      total: result.total, limit: result.limit, offset: result.offset, hasMore: result.hasMore,
    });
  }));

  // GET /deleted — org's soft-deleted rule tombstones (most recent first),
  // powering the "recently deleted" restore UI. Registered BEFORE `/:id` so the
  // literal path isn't swallowed by the id matcher.
  router.get('/deleted', requireComplianceRead, withRoute(async ({ req, res, ctx, orgId }) => {
    const { limit, offset } = parsePaginationParams(req.query);
    const deleted = await complianceRuleService.findDeleted(orgId, { limit, offset });

    ctx.log('COMPLETED', 'Listed deleted compliance rules', { count: deleted.length });
    return sendSuccess(res, 200, { rules: deleted });
  }));

  // GET /:id — single rule by ID. A team also reads its parent's propagated
  // rules, labelled exactly as the list labels them: the list shows them, so
  // opening one must not 404.
  router.get('/:id', requireComplianceRead, withRoute(async ({ req, res, orgId }) => {
    const id = uuidParam(req, res, 'id');
    if (!id) return;

    const parentOrgId = req.user?.parentOrganizationId;
    const found = await complianceRuleService.findById(id, orgId, parentOrgId);
    if (!found) return sendEntityNotFound(res, 'Rule');

    const [rule] = await withPolicyState(await withInheritedSource([found], parentOrgId));
    return sendSuccess(res, 200, { rule });
  }));

  // GET /:id/history — rule change history (org-scoped, paginated)
  router.get('/:id/history', requireComplianceRead, withRoute(async ({ req, res, orgId }) => {
    const id = uuidParam(req, res, 'id');
    if (!id) return;

    const { limit, offset } = parsePaginationParams(req.query);
    const { history, total } = await complianceRuleService.findRuleHistory(id, orgId, { limit, offset });

    return sendPaginatedNested(res, 'history', history, {
      total, limit, offset,
    });
  }));

  return router;
}
