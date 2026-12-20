// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The middleware every customer-facing billing write sits behind. */

import { requireOrgAdminAssurance } from '@pipeline-builder/api-core';
import type { RequestHandler } from 'express';
import { refuseTeamBilling } from './root-org-guard.js';

/**
 * The org policy "administrative actions require MFA" (the `org_admin_aal`
 * claim). Changing what the org pays for is an administrative action; billing
 * automation (API keys, service accounts) is legitimate, so machines pass and a
 * person needs an `aal: 2` session while the policy is on.
 */
export const ADMIN_MFA = requireOrgAdminAssurance({ machines: 'allow' }) as RequestHandler;

/** Billing is owned by the account ROOT — a team org can't mutate it (see refuseTeamBilling). */
export const ROOT_ONLY = refuseTeamBilling as RequestHandler;
