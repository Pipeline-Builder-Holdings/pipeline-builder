// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * POST /internal/notify-email — internal service-to-service email send.
 *
 * Lets other services (e.g. compliance) send email without owning an SMTP/SES
 * stack: platform owns both the EmailService and the user directory, so it
 * resolves recipients here. The caller passes `{ orgId, targetUsers, subject,
 * text }`; recipients are `targetUsers` (intersected with active org membership)
 * or, when null/empty, all active org admins/owners.
 *
 * Auth: service-token only (rejects user JWTs), same gate as /audit/events.
 *
 * Seven request shapes, told apart by the body:
 *  - **tenant email** (`compliance`, `reporting`, `ops-center`): `{ orgId,
 *    targetUsers, subject, text }`, tenant-bound to the caller's org (ops-center
 *    sends it without `targetUsers`: its failing-destination notice to the admins).
 *  - **report email** (`reporting`): `{ orgId, subject, text, html?,
 *    reportRecipients }` — one message per verified address (see `notifyReport`).
 *  - **quota notice** (`quota`): `{ quotaNotice: true, orgId, subject, text }` —
 *    a threshold notice to the org's admins/owners and billing contacts, resolved
 *    here, tenant-bound (see `notifyQuota`).
 *  - **offer notice** (`billing`): `{ offerNotice: true, orgId, subject, text,
 *    unsubscribeUrl? }` — an EXPANSION OFFER to those same people, on its own leg
 *    so a warning and a solicitation are never the same event, with RFC 8058
 *    one-click unsubscribe headers when billing supplies the URL (see `notifyOffer`).
 *  - **alert email** (`ops-center`): `{ alertEmail: true, orgId, to, subject,
 *    text }` — ONE configured address of an org's `email` alert destination
 *    (see `notifyAlert`), tenant-bound. ops-center sends it only to a VERIFIED address.
 *  - **alert verification** (`ops-center`): `{ alertVerify: true, orgId, to,
 *    verifyUrl }` — the one confirmation an unverified alert address may receive,
 *    worded by platform (see `notifyAlertVerify`), tenant-bound.
 *  - **ecosystem notice** (`plugin`): an
 *    api-core `EcosystemNotifyRequest` — recipient RULES resolved here at send
 *    time, per-user `ecosystem.*` email preferences, in-app copy + individual
 *    emails. Ecosystem notices legitimately span orgs (a publisher's managers,
 *    each installing org's approvers, the system org's moderators), so they are
 *    not tenant-bound; instead only the `plugin` service may send them, and the
 *    rules can only reach the ecosystem's own audiences (publisher managers,
 *    installing orgs' approvers, moderators, superadmins).
 */

import { createLogger, sendError, sendSuccess, errorMessage, notifyEmailLegOf, type NotifyEmailLeg, parseEcosystemNotifyRequest, recordAuthzDenial, serviceNameOf } from '@pipeline-builder/api-core';
import { ADMIN_ORG_ROLES, isAdminOrgRole } from '@pipeline-builder/api-core/wire-vocabulary';
import type { Request, Response } from 'express';
import { config } from '../config/index.js';
import { toOrgId } from '../helpers/org-id.js';
import { resolveServiceTenant } from '../helpers/service-tenant.js';
import { User, UserOrganization } from '../models/index.js';
import { deliverEcosystemNotification, holdersOfPermission } from '../services/ecosystem-notifications.js';
import { emailService } from '../utils/email.js';
import { notifyAlertEmailSchema, notifyAlertVerifyEmailSchema, notifyEmailSchema, notifyOfferEmailSchema, notifyQuotaEmailSchema, notifyReportEmailSchema, validateBody } from '../utils/validation.js';

const logger = createLogger('notify-email-controller');

/** Resolve recipient email addresses for an org. `targetUsers` (when non-empty)
 *  is intersected with active membership so a misconfigured list can't email
 *  users outside the org; null/empty falls back to all active admins/owners.
 *  Membership is filtered in JS (orgs are small and this only runs when email
 *  is enabled), which avoids Mongoose's strict union typing on `$in`. */
async function resolveRecipientEmails(orgId: string, targetUsers: string[] | null): Promise<string[]> {
  const memberships = await UserOrganization.find({ organizationId: toOrgId(orgId), isActive: true }).lean();

  const wanted = targetUsers && targetUsers.length > 0
    ? memberships.filter((m) => targetUsers.includes(String(m.userId)))
    : memberships.filter((m) => isAdminOrgRole(m.role));
  return emailsOf(wanted.map((m) => String(m.userId)));
}

/** Deduped, non-empty email addresses of `userIds`. */
async function emailsOf(userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const users = await User.find({ _id: { $in: [...new Set(userIds)] } }, 'email').lean();
  return [...new Set(users.map((u) => u.email).filter((e): e is string => typeof e === 'string' && e.length > 0))];
}

/**
 * The ONE service each single-caller leg accepts, and what anyone else is told.
 * Keyed by leg, not by caller: `reporting` and `ops-center` each use several.
 */
const LEG_CALLERS = {
  report: { caller: 'reporting', refusal: 'Only the reporting service may send report email' },
  quota: { caller: 'quota', refusal: 'Only the quota service may send quota notices' },
  offer: { caller: 'billing', refusal: 'Only the billing service may send offer notices' },
  alert: { caller: 'ops-center', refusal: 'Only the ops-center service may send alert email' },
  alertVerify: { caller: 'ops-center', refusal: 'Only the ops-center service may send alert verification email' },
  ecosystem: { caller: 'plugin', refusal: 'Only the plugin service may send ecosystem notices' },
} as const satisfies Record<Exclude<NotifyEmailLeg, 'tenant'>, { caller: string; refusal: string }>;

/** Whether the calling service owns `leg`; false once the 403 is sent and the denial recorded. */
function fromLegCaller(req: Request, res: Response, leg: keyof typeof LEG_CALLERS): boolean {
  const { caller, refusal } = LEG_CALLERS[leg];
  if (serviceNameOf(req.user) === caller) return true;
  recordAuthzDenial(req, `internal-service (${caller})`);
  sendError(res, 403, refusal);
  return false;
}

/** Who can act on what an org spends: its active admins/owners (they can cut
 *  usage) plus its billing contacts — active members whose Roles grant
 *  `billing:manage`, who may be neither admin nor owner. */
async function spendingContactEmails(orgId: string): Promise<string[]> {
  const [admins, billingContacts] = await Promise.all([
    UserOrganization.find({ organizationId: toOrgId(orgId), isActive: true, role: { $in: [...ADMIN_ORG_ROLES] } })
      .select('userId').lean(),
    holdersOfPermission(orgId, 'billing:manage'),
  ]);
  return emailsOf([...admins.map((m) => String(m.userId)), ...billingContacts]);
}

/**
 * RFC 8058 one-click unsubscribe, for mail the recipient can switch off. Bulk
 * senders' rules (Gmail, Yahoo) require it on promotional mail, and a message
 * people cannot get rid of is one they junk — which hurts every transactional
 * mail from the same sender. The `-Post` header makes the client POST, so a
 * link-prefetching scanner cannot unsubscribe anyone.
 */
function oneClickUnsubscribe(url: string | undefined): { headers?: Record<string, string> } {
  return url
    ? { headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }
    : {};
}

/**
 * Mail a quota threshold notice to the people who can act on it: the org's active
 * admins/owners (they can cut usage) PLUS its billing contacts — active members whose
 * Roles grant `billing:manage` (they can buy a bundle or upgrade the tier), who may be
 * neither admin nor owner. Resolved here, not by the caller: the quota service knows
 * counters, not people, and letting it name recipients would make a quota token a way
 * to mail anyone in the org.
 *
 * ONE message with a `to:` list, like the tenant leg and unlike the report leg: these
 * are the org's own staff, who already see one another in the member list.
 *
 * Tenant-bound: the quota service mints its token scoped to the account ROOT it is
 * notifying, so a token for org A cannot mail org B's admins whatever the body says.
 */
async function notifyQuota(req: Request, res: Response): Promise<void> {
  if (!fromLegCaller(req, res, 'quota')) return;
  const body = validateBody(notifyQuotaEmailSchema, req.body, res);
  if (!body) return;
  if (resolveServiceTenant(req, res, body.orgId) === null) return;

  try {
    const emails = await spendingContactEmails(body.orgId);
    if (emails.length === 0) {
      // Not an error: report it so the quota service logs a zero-recipient notice
      // rather than retrying one nobody can receive.
      return sendSuccess(res, 200, { ok: true, recipientCount: 0 });
    }
    const ok = await emailService.send({ to: emails, subject: body.subject, text: body.text });
    return sendSuccess(res, 200, { ok, recipientCount: emails.length });
  } catch (err) {
    logger.warn('Quota notice send failed', { orgId: body.orgId, error: errorMessage(err) });
    return sendError(res, 500, 'Failed to send quota notice');
  }
}

/**
 * Mail an EXPANSION OFFER to the people who can act on it.
 *
 * The same recipients as a quota notice — the org's admins/owners plus its
 * billing contacts — and resolved HERE for the same reason: billing knows
 * subscriptions, not people, and letting it name recipients would make a billing
 * token a way to mail anyone in the org.
 *
 * A SEPARATE LEG from the quota notice, deliberately. An offer
 * should ride the same CHANNEL rather than open a second one the account has to
 * learn — but the same channel is not the same message: one is a warning the
 * account needs and the other is a solicitation it can switch off, and the relay
 * must be able to tell them apart in its own logs and counters. Folding offers
 * into `quotaNotice` would make "we emailed them a warning" and "we emailed them
 * an advert" the same event.
 *
 * The consent AND (notices off suppresses offers on this channel) is
 * applied by the CALLER, which holds both switches from its profile read. It is
 * not re-checked here: platform does not own either switch, and a second
 * evaluation against a different read is how the two start disagreeing.
 */
async function notifyOffer(req: Request, res: Response): Promise<void> {
  if (!fromLegCaller(req, res, 'offer')) return;
  const body = validateBody(notifyOfferEmailSchema, req.body, res);
  if (!body) return;
  if (resolveServiceTenant(req, res, body.orgId) === null) return;

  try {
    const emails = await spendingContactEmails(body.orgId);
    // Not an error, same as the quota leg: report it so the caller can log a
    // zero-recipient offer rather than retrying one nobody can receive.
    if (emails.length === 0) return sendSuccess(res, 200, { ok: true, recipientCount: 0 });

    const ok = await emailService.send({
      to: emails,
      subject: body.subject,
      text: body.text,
      ...oneClickUnsubscribe(body.unsubscribeUrl),
    });
    return sendSuccess(res, 200, { ok, recipientCount: emails.length });
  } catch (err) {
    logger.warn('Offer notice send failed', { orgId: body.orgId, error: errorMessage(err) });
    return sendError(res, 500, 'Failed to send offer notice');
  }
}

/**
 * Mail a stakeholder report to addresses the reporting service verified.
 *
 * ONE MESSAGE PER ADDRESS, and not as a nicety. The tenant leg above joins its
 * recipients into a single `to:` header, which is right for an org's own admins and
 * wrong here: report recipients are managers at different companies, so a shared
 * header would disclose every address to all of them, and only one of them could have
 * been given an unsubscribe link. Per-address sending is also what makes a bounce
 * attributable — the caller suppresses an address after three, and it can only do that
 * if it learns WHICH address failed.
 *
 * Platform does not verify these addresses and does not try to: reporting owns the
 * double opt-in, the allowed-domain policy and the unsubscribe state. What platform
 * enforces is the ceiling — this caller only, its own org only, and at most
 * `REPORT_EMAIL_MAX_RECIPIENTS` per send.
 */
async function notifyReport(req: Request, res: Response): Promise<void> {
  if (!fromLegCaller(req, res, 'report')) return;
  const body = validateBody(notifyReportEmailSchema, req.body, res);
  if (!body) return;
  // Tenant-bound exactly like the leg above: a reporting token scoped to org A cannot
  // mail org B's report, whatever the body says.
  if (resolveServiceTenant(req, res, body.orgId) === null) return;

  const sent: string[] = [];
  const failed: string[] = [];
  for (const recipient of body.reportRecipients) {
    try {
      // `send` resolves false (rather than throwing) when the transport refuses, so
      // both arms have to be handled or a refused address would count as delivered.
      const ok = await emailService.send({
        to: recipient.email,
        subject: body.subject,
        text: body.text,
        ...(body.html ? { html: body.html } : {}),
        ...oneClickUnsubscribe(recipient.unsubscribeUrl),
      });
      (ok ? sent : failed).push(recipient.email);
    } catch (err) {
      // The ADDRESS never reaches the log — it is the PII this whole shape exists to
      // keep contained. The caller learns which one failed from the response.
      logger.warn('Report email send failed for one recipient', { orgId: body.orgId, error: errorMessage(err) });
      failed.push(recipient.email);
    }
  }
  return sendSuccess(res, 200, { ok: failed.length === 0, sent, failed });
}

/**
 * The alert leg: ONE message to ONE address, the target of an org's `email`
 * alert destination (an org admin configured it; it is not a member lookup).
 * ops-center only, tenant-bound to the token's org. Email switched off on
 * this deployment answers `{ ok: false, suppressed: 1 }` — not an error, and
 * not a delivery.
 */
async function notifyAlert(req: Request, res: Response): Promise<void> {
  if (!fromLegCaller(req, res, 'alert')) return;
  const body = validateBody(notifyAlertEmailSchema, req.body, res);
  if (!body) return;
  if (resolveServiceTenant(req, res, body.orgId) === null) return;
  if (config.email.enabled !== true) return sendSuccess(res, 200, { ok: false, suppressed: 1 });
  try {
    const ok = await emailService.send({ to: body.to, subject: body.subject, text: body.text });
    return sendSuccess(res, 200, { ok, recipientCount: 1 });
  } catch (err) {
    // The address never reaches the log.
    logger.warn('Alert email send failed', { orgId: body.orgId, error: errorMessage(err) });
    return sendError(res, 500, 'Failed to send email');
  }
}

/**
 * The alert-destination VERIFICATION leg: one confirmation mail to an address
 * an org admin just configured as an `email` alert destination, before any
 * alert is sent to it. Platform writes every word; the caller supplies only
 * the address and the link. So an unverified address can receive nothing but
 * "confirm this", never alert content or text the caller chose — which is what
 * stops the alert leg being a relay to arbitrary third parties.
 *
 * An address that belongs to an ACTIVE member of the org needs no confirmation:
 * the platform already verified it at sign-up. That answers `{ ok, member: true }`
 * and sends nothing, and ops-center marks the destination verified at once.
 */
async function notifyAlertVerify(req: Request, res: Response): Promise<void> {
  if (!fromLegCaller(req, res, 'alertVerify')) return;
  const body = validateBody(notifyAlertVerifyEmailSchema, req.body, res);
  if (!body) return;
  if (resolveServiceTenant(req, res, body.orgId) === null) return;
  try {
    const memberships = (await UserOrganization.find({ organizationId: toOrgId(body.orgId), isActive: true }).lean()) ?? [];
    const memberEmails = await emailsOf(memberships.map((m) => String(m.userId)));
    const wanted = body.to.toLowerCase();
    if (memberEmails.some((e) => e.toLowerCase() === wanted)) {
      return sendSuccess(res, 200, { ok: true, member: true });
    }
  } catch (err) {
    // A failed lookup only means no shortcut: the confirmation mail still goes.
    logger.warn('Alert verification membership lookup failed', { orgId: body.orgId, error: errorMessage(err) });
  }
  if (config.email.enabled !== true) return sendSuccess(res, 200, { ok: false, suppressed: 1 });
  try {
    const ok = await emailService.send({
      to: body.to,
      subject: 'Confirm this address for Pipeline Builder alerts',
      text: [
        'An administrator of a Pipeline Builder organization asked to send its monitoring alerts to this address.',
        '',
        `To start receiving them, confirm here: ${body.verifyUrl}`,
        '',
        'If you did not expect this, ignore it: nothing is sent to this address until it is confirmed.',
      ].join('\n'),
    });
    return sendSuccess(res, 200, { ok, recipientCount: 1 });
  } catch (err) {
    // The address never reaches the log.
    logger.warn('Alert verification email send failed', { orgId: body.orgId, error: errorMessage(err) });
    return sendError(res, 500, 'Failed to send email');
  }
}

async function notifyEcosystem(req: Request, res: Response): Promise<void> {
  if (!fromLegCaller(req, res, 'ecosystem')) return;
  const parsed = parseEcosystemNotifyRequest(req.body);
  if (typeof parsed === 'string') return sendError(res, 400, parsed);
  try {
    const report = await deliverEcosystemNotification(parsed);
    return sendSuccess(res, 200, { ok: true, ...report });
  } catch (err) {
    logger.warn('Ecosystem notice delivery failed', { event: parsed.event, error: errorMessage(err) });
    return sendError(res, 500, 'Failed to deliver ecosystem notice');
  }
}

export async function notifyEmail(req: Request, res: Response): Promise<void> {
  // Seven shapes, told apart by the BODY, each then checking its own caller. Dispatching
  // on the caller instead would tie a service to one leg, and `reporting` legitimately
  // uses two: the report leg for managers, the tenant leg for the one-address notice
  // that tells a lead their run is ready.
  // The leg is chosen by the contract's own dispatch (api-core `notifyEmailLegOf`),
  // the same one its clients validate against before sending. An ecosystem notice
  // names recipient RULES; a tenant email names an org.
  return NOTIFY_EMAIL_LEGS[notifyEmailLegOf(req.body)](req, res);
}

/**
 * What a caller that owns its OWN leg is told when its body reaches the tenant leg.
 * The plugin and quota services each have their own leg, whose recipients platform
 * resolves; billing reaches this relay ONLY for an offer. The tenant leg's
 * `targetUsers` would let any of them name arbitrary members instead — exactly the
 * escalation the per-service legs exist to prevent.
 */
const OWN_LEG_REQUIRED: Readonly<Record<string, string>> = {
  [LEG_CALLERS.ecosystem.caller]: 'recipients is required for an ecosystem notice',
  [LEG_CALLERS.quota.caller]: 'quotaNotice is required for a quota notice',
  [LEG_CALLERS.offer.caller]: 'offerNotice is required for an offer notice',
};

/** The tenant-email leg: compliance's, reporting's and ops-center's. */
async function notifyTenant(req: Request, res: Response): Promise<void> {
  const caller = serviceNameOf(req.user);
  if (caller && Object.hasOwn(OWN_LEG_REQUIRED, caller)) return sendError(res, 400, OWN_LEG_REQUIRED[caller]!);
  const body = validateBody(notifyEmailSchema, req.body, res);
  if (!body) return;
  const { targetUsers } = body;

  // Tenant binding (mirrors /audit/events): a non-sysadmin service token may only
  // email its OWN org's users — otherwise any service token could email any
  // org's admins an arbitrary subject/body.
  if (resolveServiceTenant(req, res, body.orgId) === null) return;

  try {
    const emails = await resolveRecipientEmails(body.orgId, targetUsers);
    if (emails.length === 0) {
      // No recipients isn't an error — the org may have no admins / no matching
      // users. Report it so the caller can log a zero-recipient delivery.
      return sendSuccess(res, 200, { ok: true, recipientCount: 0 });
    }
    const ok = await emailService.send({ to: emails, subject: body.subject, text: body.text });
    return sendSuccess(res, 200, { ok, recipientCount: emails.length });
  } catch (err) {
    logger.warn('Notify-email send failed', {
      orgId: body.orgId, error: errorMessage(err),
    });
    return sendError(res, 500, 'Failed to send email');
  }
}

/** Each request shape's handler, keyed by the leg api-core's `notifyEmailLegOf` picks. */
const NOTIFY_EMAIL_LEGS = {
  report: notifyReport,
  quota: notifyQuota,
  offer: notifyOffer,
  alert: notifyAlert,
  alertVerify: notifyAlertVerify,
  ecosystem: notifyEcosystem,
  tenant: notifyTenant,
} satisfies Record<NotifyEmailLeg, (req: Request, res: Response) => Promise<void>>;

/**
 * GET /internal/notify-email/status — `{ enabled }` from EMAIL_ENABLED. Reports
 * the instance switch only (no provider/host/sender details): the caller needs
 * a yes/no to decide whether a flow that depends on email may run at all.
 */
export function notifyEmailStatus(_req: Request, res: Response): void {
  return sendSuccess(res, 200, { enabled: config.email.enabled === true });
}
