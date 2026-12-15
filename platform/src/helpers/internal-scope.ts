// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ORG-SCOPED internal-route check, shared by every `/internal/*` endpoint
 * whose contract says "service token SCOPED to the path org": the `:orgId` is
 * validated by the endpoint's own contract params (so the controller and its
 * callers agree on which ids are valid), and the caller must be a service
 * principal whose token names that same org.
 *
 * A refusal is recorded on the `authz.denied` trail. Written directly rather than
 * through `recordAuthzDenial`, which skips GET by design (reads add noise for
 * PEOPLE): these are internal reads of org data, often of a decrypted key, and a
 * compromised caller probing other orgs is exactly what the trail is for.
 */

import { contractErrorMessage, isServicePrincipal, parseContractParams, sendError, type InternalEndpointContract } from '@pipeline-builder/api-core';
import type { Request, Response } from 'express';
import { audit } from './audit.js';

/** The `required` an `authz.denied` row carries for a token scoped to another org. */
export const ORG_SCOPED_TOKEN_RULE = 'internal-service (token scoped to the path org)';

/**
 * The path org, normalized by `endpoint`'s params schema, when the caller's
 * token is scoped to it; else answers (400 / 403) and returns undefined. The
 * endpoint's params must include `orgId`; any other param is judged afterwards
 * by the caller, so an unscoped token meets the 403 before another param's 400.
 */
export function scopedOrg(
  endpoint: InternalEndpointContract,
  req: Request,
  res: Response,
  onForbidden?: () => void,
): string | undefined {
  const params = parseContractParams(endpoint, req);
  if (!params.ok) {
    sendError(res, 400, contractErrorMessage(params));
    return undefined;
  }
  const { orgId } = params.value as { orgId: string };
  if (!isServicePrincipal(req) || String(req.user?.organizationId ?? '').toLowerCase() !== orgId) {
    audit(req, 'authz.denied', {
      outcome: 'failure',
      targetType: 'organization',
      targetId: orgId,
      affectedOrgId: orgId,
      details: { method: req.method, path: (req.originalUrl || req.url || '').split('?')[0], required: ORG_SCOPED_TOKEN_RULE },
    });
    onForbidden?.();
    sendError(res, 403, 'The service token must be scoped to the organization it asks about');
    return undefined;
  }
  return orgId;
}
