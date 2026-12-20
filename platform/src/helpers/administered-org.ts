// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { getParam } from '@pipeline-builder/api-core';
import type { Request, Response } from 'express';
import { canManageOrgScope, ensureAuthenticated, forbid } from './controller-helper.js';

/**
 * The `:id` org of an org-settings route, once the caller is known to administer
 * it (their own org, a team beneath it, or a sysadmin). Null when they don't —
 * the 401/403 is already sent and the denial recorded.
 *
 * @param action completes "You can only …" in the 403, e.g. `manage an organization you administer`.
 */
export async function administeredOrgId(req: Request, res: Response, action: string): Promise<string | null> {
  if (!ensureAuthenticated(req, res)) return null;
  const id = getParam(req.params, 'id')!;
  if (!(await canManageOrgScope(req, id))) {
    forbid(req, res, 'org-admin', `You can only ${action}`);
    return null;
  }
  return id;
}
