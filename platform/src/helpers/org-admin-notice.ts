// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tell an org's active owners and admins something, in-app AND by email.
 *
 * The one delivery path for the administrative notices that have no other
 * reader (helpers/billing-setup-notice.ts, helpers/scim-entitlement-notice.ts),
 * so "who is told" and "what counts as told" cannot drift between them.
 *
 * In-app messages are targeted per admin, not org-wide: these are warnings for
 * someone who can act on them, not something every member needs in their inbox.
 */

import { ADMIN_ORG_ROLES } from '@pipeline-builder/api-core/wire-vocabulary';
import { toOrgId } from './org-id.js';
import { Organization, User, UserOrganization } from '../models/index.js';

/** What a notice reached. `sent` is true when ANY channel delivered it. */
export interface OrgAdminNoticeOutcome {
  /** False when the org is unknown or has no active owner/admin to tell. */
  addressed: boolean;
  /** At least one email or in-app message was accepted for delivery. */
  sent: boolean;
  /** How many owners/admins were addressed. */
  admins: number;
}

/**
 * Send `subject` and the body `render(orgName)` builds to every active
 * owner/admin of `orgId`. THROWS on a read error — callers are best-effort and
 * wrap it, each with its own log line.
 */
export async function notifyOrgAdmins(
  orgId: string,
  subject: (orgName: string) => string,
  render: (orgName: string) => string,
): Promise<OrgAdminNoticeOutcome> {
  const [org, admins] = await Promise.all([
    Organization.findById(toOrgId(orgId)).select('name').lean(),
    UserOrganization.find({ organizationId: toOrgId(orgId), isActive: true, role: { $in: [...ADMIN_ORG_ROLES] } })
      .select('userId').lean(),
  ]);
  if (!org || admins.length === 0) return { addressed: false, sent: false, admins: 0 };
  const orgName = (org as { name: string }).name;
  const title = subject(orgName);
  const content = render(orgName);

  const users = await User.find({ _id: { $in: admins.map((a) => a.userId) } }).select('email').lean();
  const emails = users.map((u) => (u as { email: string }).email).filter(Boolean);

  const { emailService } = await import('../utils/email.js');
  const { sendInAppNotificationConfirmed } = await import('./in-app-notify.js');
  const outcomes = await Promise.all([
    emails.length > 0 ? emailService.send({ to: emails, subject: title, text: content }) : Promise.resolve(false),
    ...admins.map((a) => sendInAppNotificationConfirmed({
      recipientOrgId: orgId,
      recipientUserId: String((a as { userId: unknown }).userId),
      subject: title,
      content,
    })),
  ]);
  return { addressed: true, sent: outcomes.some(Boolean), admins: admins.length };
}
