// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Your plan couldn't be set up" notice.
 *
 * When billing refuses the plan chosen at signup for a reason no retry can
 * change (services/billing-provision.ts), the org keeps working on the free
 * developer tier — and without this, nobody would know: the customer picked a
 * paid plan and simply doesn't have it. So the org's owners and admins are told,
 * in-app and by email, and Usage & billing shows them a "choose a plan" prompt
 * (Organization.billingSetupRefusedAt) until a subscription exists.
 *
 * Sent once per refusal: a refusal clears the pending marker, so it is never
 * retried and never re-notified. Fire-and-forget: a notification failure never
 * changes the provisioning outcome.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { notifyOrgAdmins } from './org-admin-notice.js';

const logger = createLogger('billing-setup-notice');

/**
 * Tell an org's owners/admins that the plan chosen at signup was not set up.
 * Never throws; returns whether a notice was sent (false when the org has no
 * active admin, or no channel delivered it).
 */
export async function notifyBillingSetupRefused(orgId: string, { planId, reason }: { planId: string; reason: string }): Promise<boolean> {
  try {
    const outcome = await notifyOrgAdmins(
      orgId,
      (orgName) => `Your plan couldn't be set up for ${orgName}`,
      (orgName) => `${orgName} signed up for the ${planId} plan, but billing could not set it up (${reason}). `
        + `${orgName} is on the free developer tier until a plan is chosen.\n\n`
        + 'Open Usage & billing and choose a plan to subscribe.',
    );
    if (!outcome.addressed) return false;
    if (!outcome.sent) {
      logger.warn('Billing-setup-refused notice reached nobody (email and in-app both failed)', { orgId, planId, admins: outcome.admins });
      return false;
    }
    logger.info('Notified admins that the signup plan could not be set up', { orgId, planId, reason, admins: outcome.admins });
    return true;
  } catch (err) {
    logger.warn('Billing-setup-refused notification failed (best-effort)', { orgId, planId, error: errorMessage(err) });
    return false;
  }
}
