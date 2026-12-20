// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Request } from 'express';
import { audit } from './audit.js';
import type { JitProvisionResult } from '../services/sso-jit-service.js';

/**
 * Audit what a single sign-on did to the person's place in the org: the
 * membership it created, or the mapped Roles it changed. Nothing is recorded
 * when neither moved, which is every ordinary repeat sign-in.
 *
 * @param idp how they came in, recorded as-is (`provider`, and `protocol` on SAML).
 */
export function auditJitOutcome(
  req: Request,
  orgId: string,
  userId: string,
  idp: { provider: string; protocol?: 'saml' },
  jit: JitProvisionResult,
): void {
  const about = { targetType: 'user', targetId: userId, affectedOrgId: orgId };
  const { matchedGroups, rolesAdded, rolesRemoved } = jit;
  if (jit.membershipCreated) {
    audit(req, 'sso.jit.provision', { ...about, details: { ...idp, matchedGroups, roles: rolesAdded } });
  } else if (rolesAdded.length > 0 || rolesRemoved.length > 0) {
    audit(req, 'sso.jit.role.change', { ...about, details: { ...idp, matchedGroups, added: rolesAdded, removed: rolesRemoved } });
  }
}
