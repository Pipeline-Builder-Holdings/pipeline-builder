// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  ErrorCode,
  SYSTEM_ORG_ID,
  actorId,
  audited,
  getParam,
  recordAudit,
  requireSystemOrgPermission,
  sendBadRequest,
  sendError,
  sendSuccess,
} from '@pipeline-builder/api-core';
import { createAuthenticatedWithOrgRoute, withRoute } from '@pipeline-builder/api-server';
import { createCannedResponse, deleteCannedResponse, listCannedResponses, updateCannedResponse } from '@pipeline-builder/pipeline-data';
import type { Router } from 'express';

/** Bounds on a canned reply. The body matches the note bound — both are prose a
 *  staff member writes once, and a template is if anything shorter. */
const CANNED_TITLE_MAX = 200;
const CANNED_BODY_MAX = 5000;

/** The audit row every template write records. Templates are system-wide, so the org is the system's. */
function auditCannedWrite(userId: string, id: string, details: Record<string, unknown>): void {
  recordAudit({
    action: 'support.canned.write',
    actorId: actorId({ userId }),
    orgId: SYSTEM_ORG_ID,
    targetType: 'support_canned_response',
    targetId: id,
    details,
  });
}

/** Mount the canned-response template routes on the support-case router. */
export function registerCannedResponseRoutes(router: Router): void {
  // --- Canned responses: STAFF ONLY, read and write --------------------------
  //
  // Not under `/support/:id` at all — a template belongs to no case. Every
  // `/support/:id/<verb>` route above ends in a literal segment, so
  // `/support/canned/:id` can only collide with one when a template id equals
  // that verb — and template ids are uuids.
  //
  // System-wide rather than per-tenant: these are the vendor's own wording for
  // recurring questions, authored once and reused across every customer, so the
  // table carries no `org_id` and RLS does not apply to it. That is precisely
  // why the READ is gated as hard as the writes — there is no tenancy boundary
  // underneath to fall back on.
  router.get(
    '/support/canned',
    ...createAuthenticatedWithOrgRoute(),
    ...requireSystemOrgPermission('support_content:write'),
    withRoute(async ({ res }) => sendSuccess(res, 200, { responses: await listCannedResponses() })),
  );

  router.post(
    '/support/canned',
    ...createAuthenticatedWithOrgRoute(),
    ...requireSystemOrgPermission('support_content:write'),
    audited('support.canned.write'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const body = (req.body ?? {}) as { title?: unknown; body?: unknown };
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const text = typeof body.body === 'string' ? body.body.trim() : '';
      if (!title || title.length > CANNED_TITLE_MAX) {
        return sendBadRequest(res, `title is required and must be at most ${CANNED_TITLE_MAX} characters`, ErrorCode.VALIDATION_ERROR);
      }
      if (!text || text.length > CANNED_BODY_MAX) {
        return sendBadRequest(res, `body is required and must be at most ${CANNED_BODY_MAX} characters`, ErrorCode.VALIDATION_ERROR);
      }
      const created = await createCannedResponse(title, text, userId);
      // The TITLE but not the body: the title identifies which template moved,
      // and the body is the thing a reviewer would read in the template
      // itself rather than in a trail.
      auditCannedWrite(userId, created.id, { title, created: true });
      ctx.log('COMPLETED', 'Canned response created', { id: created.id });
      return sendSuccess(res, 201, { response: created });
    }),
  );

  router.patch(
    '/support/canned/:id',
    ...createAuthenticatedWithOrgRoute(),
    ...requireSystemOrgPermission('support_content:write'),
    audited('support.canned.write'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const id = getParam(req.params, 'id');
      if (!id) return sendBadRequest(res, 'Template id is required', ErrorCode.MISSING_REQUIRED_FIELD);
      const body = (req.body ?? {}) as { title?: unknown; body?: unknown };
      const fields: { title?: string; body?: string } = {};
      if (body.title !== undefined) {
        // Measured AFTER trimming, as create measures it.
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title || title.length > CANNED_TITLE_MAX) {
          return sendBadRequest(res, `title must be a non-empty string of at most ${CANNED_TITLE_MAX} characters`, ErrorCode.VALIDATION_ERROR);
        }
        fields.title = title;
      }
      if (body.body !== undefined) {
        const text = typeof body.body === 'string' ? body.body.trim() : '';
        if (!text || text.length > CANNED_BODY_MAX) {
          return sendBadRequest(res, `body must be a non-empty string of at most ${CANNED_BODY_MAX} characters`, ErrorCode.VALIDATION_ERROR);
        }
        fields.body = text;
      }
      if (fields.title === undefined && fields.body === undefined) {
        return sendBadRequest(res, 'Nothing to change', ErrorCode.VALIDATION_ERROR);
      }
      const updated = await updateCannedResponse(id, fields, userId);
      // 404 rather than 409 on a retired template: from the caller's side it is
      // simply not there to edit, and resurrecting one should be a deliberate
      // new row rather than a side effect of fixing a typo.
      if (!updated) return sendError(res, 404, 'No such canned response', ErrorCode.NOT_FOUND);

      auditCannedWrite(userId, id, { fields: Object.keys(fields) });
      ctx.log('COMPLETED', 'Canned response updated', { id, fields: Object.keys(fields) });
      return sendSuccess(res, 200, { id });
    }),
  );

  router.delete(
    '/support/canned/:id',
    ...createAuthenticatedWithOrgRoute(),
    ...requireSystemOrgPermission('support_content:write'),
    audited('support.canned.write'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const id = getParam(req.params, 'id');
      if (!id) return sendBadRequest(res, 'Template id is required', ErrorCode.MISSING_REQUIRED_FIELD);
      // SOFT: a retired template is still the explanation of what a past reply
      // said, and deleting the row would leave old correspondence unaccountable
      // for its own wording.
      const removed = await deleteCannedResponse(id, userId);
      if (!removed) return sendError(res, 404, 'No such canned response', ErrorCode.NOT_FOUND);
      auditCannedWrite(userId, id, { retired: true });
      ctx.log('COMPLETED', 'Canned response retired', { id });
      return sendSuccess(res, 200, { id });
    }),
  );
}
