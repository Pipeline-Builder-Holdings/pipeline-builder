// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  SYSTEM_ORG_ID,
  sendError,
  sendBadRequest,
  ErrorCode,
  getParam,
  isSystemAdmin,
  isServicePrincipal,
  requirePermission,
  validateBody,
  MessageCreateSchema,
  MessageReplySchema,
  audited,
  resolveRecipientAlias,
  sendEntityNotFound,
  userHasPermission,
  errorMessage,
  actorId,
  recordAudit,
  refuseWeakSession,
} from '@pipeline-builder/api-core';
import { withRoute, createAuthenticatedWithOrgRoute, incCounter, observe, type SSEManager } from '@pipeline-builder/api-server';
import { schema, findCaseByThread, stampFirstResponse } from '@pipeline-builder/pipeline-data';
import { Router } from 'express';
import { registerOpenSupportRoute } from './open-support.js';
import { RESERVED_CHANNELS, validateRecipient } from '../helpers/new-message.js';
import { isRecipientReachable, isTargetUserReachable } from '../helpers/org-reachability.js';
import { authorizeCaseParticipant } from '../helpers/support-case-authz.js';
import { messageService } from '../services/message-service.js';
import { resolveCasePage } from '../services/oncall-sweep.js';
import { SUPPORT_CHANNEL, persistAndRespond, sendLimiter } from '../services/send-message.js';

type MessageInsert = typeof schema.message.$inferInsert;

/** `messages.subject` is varchar(500); a derived subject is cut to fit. */
const SUBJECT_COLUMN_MAX = 500;
/** How much of the announcement a follow-up thread quotes — context, not a copy. */
const ANNOUNCEMENT_QUOTE_CHARS = 600;
/** The refusal for a staff reply on a broadcast. */
const ANNOUNCEMENT_ONE_WAY =
  'Announcements are one-way. Answer the customer in their own support thread, which their reply to this announcement started.';

/**
 * The opening message of the support thread a customer's announcement reply
 * starts: their words first, then the announcement quoted beneath so the desk
 * reads it in context. `messages` has no column referencing another thread, so
 * the quote IS the link — it names the announcement and when it went out.
 */
export function announcementFollowUp(
  announcement: { subject: string; content: string; createdAt?: Date | string | null },
  reply: string,
): { subject: string; content: string } {
  const sent = announcement.createdAt ? new Date(announcement.createdAt) : null;
  const when = sent && !Number.isNaN(sent.getTime()) ? ` (sent ${sent.toISOString().slice(0, 10)})` : '';
  const body = announcement.content.length > ANNOUNCEMENT_QUOTE_CHARS
    ? `${announcement.content.slice(0, ANNOUNCEMENT_QUOTE_CHARS).trimEnd()}…`
    : announcement.content;
  const quoted = body.split('\n').map((line) => `> ${line}`).join('\n');
  return {
    subject: `Re: ${announcement.subject}`.slice(0, SUBJECT_COLUMN_MAX),
    content: `${reply}\n\n---\nIn reply to the announcement "${announcement.subject}"${when}:\n${quoted}`,
  };
}

/**
 * Create the message creation router (authenticated).
 *
 * Registers:
 * - POST /messages           -- create a new announcement or conversation
 * - POST /messages/support   -- contact the support desk (recipient forced)
 * - POST /messages/:id/reply -- reply to an existing thread
 * @param sseManager - SSE manager for pushing real-time notifications
 * @returns Express Router
 */
export function createCreateMessageRoutes(sseManager: SSEManager): Router {
  const router = Router();

  // POST /messages — Create new message. `audited` declares the ONLY action this
  // route emits: a sysadmin org-wide announcement. 1:1 conversations are
  // deliberately not audited (see the emission below).
  router.post('/', ...createAuthenticatedWithOrgRoute(), requirePermission('messages:write'), sendLimiter, audited('message.announcement.create'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    // Validate request body with Zod schema
    const validation = validateBody(req, MessageCreateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    const { recipientOrgId: rawRecipientOrgId, recipientUserId, messageType, subject, content, priority, channel, attachmentIds } = validation.value;

    // Resolve email-like aliases (e.g., support@pipeline-builder -> system)
    const { resolvedOrgId: recipientOrgId, wasAlias, originalValue } = resolveRecipientAlias(rawRecipientOrgId);
    if (wasAlias) {
      ctx.log('INFO', 'Resolved recipient alias', { alias: originalValue, resolvedTo: recipientOrgId });
    }

    // Synchronous recipient-shape rules (announcement authority + '*' broadcast
    // reservation + per-user targeting) — see validateRecipient for each rule.
    const rejection = validateRecipient({
      messageType,
      recipientOrgId,
      recipientUserId,
      isSysadmin: isSystemAdmin(req),
    });
    if (rejection) {
      return rejection.status === 403
        ? sendError(res, 403, rejection.message, rejection.code)
        : sendBadRequest(res, rejection.message, rejection.code);
    }

    // Reserved channels belong to the platform: `support` is filed through
    // POST /messages/support (severity admission + the case decision), and
    // `notifications` is what POST /internal/notify writes. A member stamping
    // either here would skip that admission (an unentitled `urgent` in the
    // desk's support filter) or dress an ordinary message as a system notice.
    // Sysadmins and service principals (support replies out) may use them.
    if (channel && RESERVED_CHANNELS.has(channel.toLowerCase()) && !isSystemAdmin(req) && !isServicePrincipal(req)) {
      return sendError(
        res,
        403,
        `The "${channel.toLowerCase()}" channel is reserved; contact support through the support form instead`,
        ErrorCode.INSUFFICIENT_PERMISSIONS,
      );
    }

    // Cross-tenant send gate. A non-sysadmin member may only start a
    // conversation with an org they could also RECEIVE from — mirroring the
    // read-visibility model in `buildMessageConditions`. Reachable recipients:
    //   - the caller's OWN org;
    //   - the SYSTEM support inbox (support channel — always reachable);
    //   - an org within the caller's ACCOUNT (same root org → team hierarchy).
    // Without this, any member could drop an unsolicited message into an
    // arbitrary tenant's inbox (the recipient can read it). Sysadmins and
    // service principals (support-replies-out, internal automation) may target
    // any org and bypass the gate. Announcements are '*' broadcasts already
    // gated to sysadmins above, so they never reach here as a concrete org.
    if (
      messageType === 'conversation'
      && !isSystemAdmin(req)
      && !isServicePrincipal(req)
      && !(await isRecipientReachable(orgId, recipientOrgId))
    ) {
      ctx.log('WARN', 'Blocked cross-tenant message recipient', { recipientOrgId });
      return sendError(
        res,
        403,
        'You cannot send a message to that organization',
        ErrorCode.INSUFFICIENT_PERMISSIONS,
      );
    }

    // Per-user target must be an ACTIVE member of the recipient org, else the DM
    // black-holes (viewer-scoping surfaces it to that user alone; a non-member
    // is nobody). Reject the mistake up front. Fail-open on an indeterminate
    // platform lookup — this is a correctness guard, not an authz boundary
    // (the recipient still can't read anything they're not scoped for).
    if (recipientUserId && !(await isTargetUserReachable(recipientOrgId, recipientUserId))) {
      ctx.log('WARN', 'Blocked DM to non-member recipient user', { recipientOrgId });
      return sendBadRequest(res, 'recipientUserId is not an active member of the recipient organization', ErrorCode.VALIDATION_ERROR);
    }

    ctx.log('INFO', 'Creating message', { messageType, recipientOrgId, subject });

    const messageData: MessageInsert = {
      orgId,
      recipientOrgId: recipientOrgId.toLowerCase() === '*' ? '*' : recipientOrgId.toLowerCase(),
      // Per-user target (null = whole recipient org). Guarded above to be absent
      // on announcements / '*' broadcasts.
      recipientUserId: recipientUserId ?? null,
      messageType,
      channel: channel?.toLowerCase() ?? null,
      subject,
      content,
      priority,
      createdBy: userId,
      updatedBy: userId,
    };

    return persistAndRespond(sseManager, ctx, res, {
      data: messageData,
      orgId,
      userId,
      attachmentIds,
      partialAttachmentWarning: 'Some attachments did not link',
      completed: { label: 'Message created', details: { messageType } },
      notification: {
        recipientOrgId,
        subject,
        targeted: !!recipientUserId,
        senderOrgId: orgId,
        messageType,
      },
      // Audit ONLY admin broadcasts. Announcements are sysadmin org-wide
      // broadcasts (gated above to messageType==='announcement' + recipient '*');
      // 1:1 conversations/replies are intentionally NOT audited — they are noisy
      // and would pull private message content into the trail. `details` carries
      // SAFE METADATA ONLY (subject/type/recipient scope) — never the body.
      // Fire-and-forget: emission never throws and is not awaited.
      afterInsert: (message) => {
        if (messageType !== 'announcement') return;
        recordAudit({
          action: 'message.announcement.create',
          actorId: actorId({ userId }),
          orgId,
          targetId: message.id,
          details: {
            subject,
            messageType,
            recipientScope: 'org-wide',
          },
        });
      },
      successMessage: 'Message created successfully',
    });
  }));

  registerOpenSupportRoute(router, sseManager);

  // POST /messages/:id/reply — Reply to a thread
  /**
   * The reply handler, built once and mounted twice.
   *
   * `supportScoped` is the SECOND mount: `POST /messages/support/:id/reply`,
   * gated on `messages:read` instead of `messages:write`. That carve-out exists
   * because the person who raised a support case usually holds read and not
   * write — `POST /messages/support` is already gated that way for exactly this
   * reason, so without it the people the support form is built for could open a
   * request and then be unable to answer the reply.
   *
   * Sharing the body rather than copying it: the thread-root invariant, the
   * participant check, the private-thread targeting and the first-response
   * measurement are all load-bearing, and a second copy would drift from this
   * one on the next change to either.
   */
  const makeReplyHandler = (supportScoped: boolean) => withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id');

    if (!id) return sendBadRequest(res, 'Message ID is required', ErrorCode.MISSING_REQUIRED_FIELD);

    // Validate request body with Zod schema
    const validation = validateBody(req, MessageReplySchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    const { content, attachmentIds } = validation.value;

    // Find the root message, VIEWER-SCOPED: if the root is targeted at a specific
    // user, only that user (and the sender org / system org) can load it — so a
    // non-target member of the recipient org can't reply into a private thread.
    const rootMessage = await messageService.findVisibleById(id, orgId);
    if (!rootMessage) {
      return sendEntityNotFound(res, 'Message');
    }

    // Thread-root invariant: the target must be a root message (not itself a
    // reply). Allowing replies-to-replies creates orphan grandchildren — the
    // thread reader walks `threadId === root.id`, so a deeper hierarchy is
    // invisible from the UI. Force the client to reply to the root.
    if (rootMessage.threadId) {
      return sendBadRequest(
        res,
        'Cannot reply to a reply. Reply to the root message of the thread instead.',
        ErrorCode.VALIDATION_ERROR,
      );
    }

    // Validate the user can reply (must be sender org, recipient org, or system org)
    const isSender = rootMessage.orgId.toLowerCase() === orgId;
    const isRecipient = rootMessage.recipientOrgId.toLowerCase() === orgId;
    const isBroadcast = rootMessage.recipientOrgId === '*';
    const isSystem = orgId === SYSTEM_ORG_ID;
    // WHO IS SUPPORT STAFF: the permission that says so, not system-org
    // membership — the same test the case status route applies. A system-org
    // member without it (billing, finance) must neither answer a tenant's case on
    // the support door nor stop its response clock and close its on-call page.
    const isSupportStaff = isSystem && userHasPermission(req, 'support_cases:write');

    if (!isSender && !isRecipient && !isBroadcast && !isSystem) {
      return sendError(res, 403, 'You are not a participant in this conversation', ErrorCode.INSUFFICIENT_PERMISSIONS);
    }

    // A system-org member who is NOT support staff (billing, finance) has no
    // business in a tenant's case: their reply would land in the thread as the
    // system org's — i.e. read as support's answer.
    if (isSystem && !isSupportStaff && rootMessage.channel?.toLowerCase() === SUPPORT_CHANNEL) {
      return sendError(res, 403, 'Only support staff may reply to a support case', ErrorCode.INSUFFICIENT_PERMISSIONS);
    }

    // A STAFF reply on a support thread is a cross-tenant act: it stops the
    // case's response clock and closes its on-call page. It is held to the
    // staff routes' bar (`requireSystemOrgPermission` / the status route's
    // staff branch) — a person's own aal2 session — and a weaker session is
    // REFUSED with the same step-up error, never silently downgraded to a
    // customer reply (that would put staff words in the thread unmarked).
    if (isSupportStaff && rootMessage.channel?.toLowerCase() === SUPPORT_CHANNEL
      && refuseWeakSession(req, res, { minAssurance: 2 })) {
      return undefined;
    }

    // The support carve-out's own gate. This mount runs on `messages:read`, so
    // the participant check above is not sufficient on its own — org-wide
    // visibility means ANY reader in the sender org passes it, and replying on a
    // case is a narrower right than reading one.
    //
    // Admitted: the case's AUTHOR, and its current `tenant_contact`. The second
    // is not optional — tenant-side reassignment exists so a case can change
    // hands when its opener goes on leave, and if the new owner cannot reply the
    // reassignment is cosmetic.
    //
    // Deliberately NOT "any designated contact": that needs the cross-service
    // entitlement read on every reply, adding latency and a second degraded-mode
    // question to a path whose answer is already on rows this service holds.
    if (supportScoped) {
      if (rootMessage.channel?.toLowerCase() !== SUPPORT_CHANNEL) {
        return sendBadRequest(res, 'That thread is not a support case', ErrorCode.VALIDATION_ERROR);
      }
      // This door is for the tenant side; support staff are admitted as staff.
      if (!isSupportStaff) {
        const supportCase = await findCaseByThread(id);
        const participants = { createdBy: rootMessage.createdBy, tenantContact: supportCase?.tenantContact };
        if (!authorizeCaseParticipant(res, participants, userId,
          'Only the person who raised this case, or the contact it is assigned to, can reply to it')) {
          return undefined;
        }
      }
    }

    // ANNOUNCEMENTS ARE ONE-WAY. A broadcast goes to every org, so its thread
    // has no single counterparty: a staff reply on it would be addressed to the
    // system org itself, and a customer's reply on it would sit in a thread
    // every org can open. Instead:
    //   - staff are refused, and answer the customer in the customer's thread;
    //   - a customer's reply STARTS that thread: a new support conversation
    //     between their org and the system org, opening with their words and
    //     the announcement quoted. No support case is opened (no entitlement
    //     read, no incident spent) — it is correspondence, like an unentitled
    //     support send.
    if (isBroadcast) {
      if (isSystem) return sendBadRequest(res, ANNOUNCEMENT_ONE_WAY, ErrorCode.VALIDATION_ERROR);

      const followUp = announcementFollowUp(rootMessage, content);
      ctx.log('INFO', 'Starting a support thread from an announcement reply', { announcementId: id });
      return persistAndRespond(sseManager, ctx, res, {
        data: {
          orgId,
          threadId: null,
          recipientOrgId: SYSTEM_ORG_ID,
          recipientUserId: null,
          messageType: 'conversation',
          channel: SUPPORT_CHANNEL,
          subject: followUp.subject,
          content: followUp.content,
          // The announcement's urgency was the vendor's; the customer's reply
          // carries none of it.
          priority: 'normal',
          createdBy: userId,
          updatedBy: userId,
        },
        orgId,
        userId,
        attachmentIds,
        partialAttachmentWarning: 'Some reply attachments did not link',
        completed: { label: 'Support thread started from announcement', details: { announcementId: id } },
        notification: {
          recipientOrgId: SYSTEM_ORG_ID,
          subject: followUp.subject,
          targeted: false,
          senderOrgId: orgId,
          messageType: 'conversation',
        },
        successMessage: 'Reply sent to the support team as a new conversation',
      });
    }

    ctx.log('INFO', 'Replying to thread', { threadId: id });

    // Determine the recipient for the reply: the root's sender answers its
    // recipient; everyone else (the recipient, or the system org stepping into
    // a thread between two other orgs) answers the original sender. The system
    // org is no exception when it STARTED the thread — answering "the original
    // sender" there addressed the follow-up to itself, out of the tenant's view.
    const replyRecipientOrgId = isSender ? rootMessage.recipientOrgId : rootMessage.orgId;

    // A reply is ALWAYS a conversation. Pinned rather than copied from the root
    // so no reply can ever persist as an `announcement`-typed row.
    const replyMessageType = 'conversation' as const;

    // Keep a per-user targeted thread private: when the reply is addressed BACK
    // to the org that held the targeted user (rootMessage.recipientOrgId), carry
    // the target forward so only that user sees it. Replies toward the sender org
    // stay org-wide (the sender side was always org-wide). Null-safe: an untargeted
    // root yields null on both branches (today's behavior).
    const replyRecipientUserId =
      replyRecipientOrgId.toLowerCase() === rootMessage.recipientOrgId.toLowerCase()
        ? rootMessage.recipientUserId ?? null
        : null;

    const replyData: MessageInsert = {
      orgId,
      threadId: id,
      recipientOrgId: replyRecipientOrgId,
      recipientUserId: replyRecipientUserId,
      messageType: replyMessageType,
      // Replies inherit the root message's channel so the thread stays
      // in one bucket — system-org filtering by channel sees the whole
      // conversation, not just the first message.
      channel: rootMessage.channel?.toLowerCase() ?? null,
      subject: rootMessage.subject,
      content,
      priority: rootMessage.priority,
      createdBy: userId,
      updatedBy: userId,
    };

    return persistAndRespond(sseManager, ctx, res, {
      data: replyData,
      orgId,
      userId,
      attachmentIds,
      partialAttachmentWarning: 'Some reply attachments did not link',
      completed: { label: 'Reply created', details: { threadId: id } },
      notification: {
        recipientOrgId: replyRecipientOrgId,
        threadId: id,
        subject: rootMessage.subject,
        targeted: !!replyRecipientUserId,
        senderOrgId: orgId,
        messageType: replyMessageType,
      },
      afterInsert: async () => {
        // --- The measured number -----------------------------------------------
        //
        // First response is what the response target is SOLD on, so it is stamped
        // here — the moment staff first answer — rather than derived later from
        // message timestamps, which would have to re-infer "was that reply from
        // staff" on every read.
        //
        // `isSupportStaff` is the staff test: a tenant replying to its own case is
        // not a response to it, and neither is a system-org member who is not support. `stampFirstResponse` carries `first_response_at IS NULL`
        // in its WHERE clause, so a second staff reply cannot move the number — the
        // guard is in the UPDATE, not in a caller's check.
        if (isSupportStaff && rootMessage.channel?.toLowerCase() === SUPPORT_CHANNEL) {
          try {
            const supportCase = await findCaseByThread(id);
            const stamped = supportCase ? await stampFirstResponse(supportCase.id) : false;
            if (supportCase && stamped) {
              // Elapsed WALL time minus time spent waiting on the customer, which is
              // the only version of this number a customer would accept: a case we
              // answered in an hour, where the tenant took four days to reply, is
              // not a four-day first response.
              const waited = Math.max(0, (Date.now() - new Date(supportCase.createdAt).getTime()) / 1000);
              const paused = supportCase.awaitingTotalSeconds ?? 0;
              observe('support_first_response_seconds', { level: supportCase.level, severity: supportCase.severity }, Math.max(0, waited - paused));
              incCounter('support_cases_total', { action: 'first_response' });
              // Close the on-call page this case may be holding open. HERE and not
              // in the sweep: `stamped` is true only for the reply that actually
              // stopped the clock, so this is the one edge in the system, and
              // finding it from the sweep would mean polling for the absence of a
              // row this request just wrote. Awaited rather than fired and
              // forgotten so a failure is logged against this request, and
              // never thrown — the customer's answer is already saved, and a stale
              // open page is a nuisance where a 500 on a successful reply is a bug.
              // A `resolve` for a key that never triggered is a provider-side
              // no-op, which is what lets the sweep keep no state at all.
              await resolveCasePage(supportCase.id);
            }
            // Audited on the STAFF side only. A tenant replying to its own case is
            // ordinary correspondence; a vendor reply is the act the response target
            // is measured against, and `firstResponse` records whether THIS reply
            // was the one that stopped the clock.
            recordAudit({
              action: 'support.case.reply',
              actorId: actorId({ userId }),
              orgId,
              affectedOrgId: rootMessage.orgId,
              targetType: 'support_case',
              targetId: id,
              details: { firstResponse: stamped },
            });
            incCounter('support_cases_total', { action: 'staff_replied' });
          } catch (err) {
            // The reply is committed. Losing the measurement is bad; rejecting a
            // staff reply because the measurement failed is worse.
            ctx.log('WARN', 'Support first-response stamp failed', { threadId: id, error: errorMessage(err) });
            incCounter('support_cases_total', { action: 'first_response_failed' });
          }
        }
      },
      successMessage: 'Reply sent successfully',
    });
  });

  // The ordinary reply: any participant holding `messages:write`.
  router.post('/:id/reply', ...createAuthenticatedWithOrgRoute(), requirePermission('messages:write'), sendLimiter, makeReplyHandler(false));

  /**
   * The SUPPORT reply, gated on `messages:read`.
   *
   * Mounted ABOVE nothing in particular but kept distinct from `/:id/reply` so
   * the permission floors stay separate and visible. The handler applies the
   * extra eligibility check (support channel, and caller is the case's author or
   * its current tenant contact) — a write holder has the route above and does
   * not need this one, so it deliberately does NOT widen reply rights for
   * anybody who already had them.
   */
  router.post('/support/:id/reply', ...createAuthenticatedWithOrgRoute(), requirePermission('messages:read'), sendLimiter, makeReplyHandler(true));

  return router;
}
