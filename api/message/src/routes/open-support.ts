// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import {
  SYSTEM_ORG_ID,
  sendError,
  sendBadRequest,
  ErrorCode,
  getPrimarySupportAlias,
  requirePermission,
  validateBody,
  MessageCreateSchema,
  resolveRecipientAlias,
  errorMessage,
  actorId,
  admitCaseSeverity,
  recordAudit,
  responseDueAt,
} from '@pipeline-builder/api-core';
import { withRoute, createAuthenticatedWithOrgRoute, incCounter, type SSEManager } from '@pipeline-builder/api-server';
import { schema, countCasesInWindow, openSupportCase, isPremiumSupportContact } from '@pipeline-builder/pipeline-data';
import type { Router } from 'express';
import { config } from '../config.js';
import { isRecipientReachable } from '../helpers/org-reachability.js';
import { SUPPORT_CHANNEL, persistAndRespond, sendLimiter } from '../services/send-message.js';
import { fetchSupportEntitlement } from '../services/support-entitlement-client.js';
import { consumeSupportIncident, refundSupportIncident } from '../services/support-incident-client.js';

type MessageInsert = typeof schema.message.$inferInsert;

/** Mount `POST /messages/support`, which files a support request and opens its case. */
export function registerOpenSupportRoute(router: Router, sseManager: SSEManager): void {
  // POST /messages/support — Contact the support desk.
  //
  // Reaching support is SELF-SERVICE: every member who can open the messages
  // page must be able to file a request, including a read-only member who holds
  // no `messages:write` and therefore cannot use POST / (whose write gate stays
  // correct for ordinary org-to-org sends). So the floor here is the same
  // `messages:read` the inbox itself requires — and it rides the ROUTE, not the
  // handler, so the generated route table advertises it truthfully. Plain
  // `requirePermission`, never `requirePermissionOrService`: a service principal
  // has no support request of its own to file (support-replies-out go back
  // through POST /, where a service token may target any org).
  //
  // Shares the send limiter with POST / and POST /:id/reply — one org can't
  // flood the desk by switching routes.
  //
  // Deliberately NOT audited, exactly like the 1:1 conversation POST / creates:
  // only admin broadcasts and the destructive delete/restore/purge reach the
  // central trail (see the `audited` note on POST / and the route-coverage
  // exception that records this).
  router.post('/support', ...createAuthenticatedWithOrgRoute(), requirePermission('messages:read'), sendLimiter, withRoute(async ({ req, res, ctx, orgId, userId }) => {
    // The recipient is NOT a client input on this route. Whatever the body
    // carried for recipientOrgId / recipientUserId / messageType / channel is
    // OVERWRITTEN here, before validation — a forged recipient is discarded,
    // never honoured and never an error the caller can probe. Everything else
    // (subject / content / priority / attachmentIds) goes through the SAME
    // MessageCreateSchema the ordinary send validates against.
    const supportAlias = getPrimarySupportAlias();
    req.body = {
      ...(req.body as Record<string, unknown> | undefined),
      recipientOrgId: supportAlias,
      recipientUserId: undefined,
      messageType: 'conversation' as const,
      channel: SUPPORT_CHANNEL,
    };

    const validation = validateBody(req, MessageCreateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    // Read back ONLY the caller-owned fields; the recipient is re-derived from
    // the forced alias below rather than from the validated body, so no schema
    // change can ever let a client value decide where this lands.
    const { subject, content, priority, attachmentIds } = validation.value;

    // Same alias resolution the ordinary send uses (support@… → system org).
    // When SUPPORT_ALIASES is unconfigured the primary alias is the well-known
    // fallback, which resolves to itself — the support desk is the system org
    // either way, so fall back to it explicitly rather than addressing a
    // nonexistent org named after the alias.
    const { resolvedOrgId, wasAlias } = resolveRecipientAlias(supportAlias);
    const recipientOrgId = wasAlias ? resolvedOrgId : SYSTEM_ORG_ID;

    // Same reachability semantics as POST / — the system support inbox is
    // reachable from every org (its fast path needs no lookup). Asserted rather
    // than assumed so that if the support desk ever moves off the system org,
    // this route can't quietly become a cross-tenant send path.
    if (!(await isRecipientReachable(orgId, recipientOrgId))) {
      ctx.log('WARN', 'Support inbox is not reachable', { recipientOrgId });
      return sendError(res, 403, 'You cannot send a message to that organization', ErrorCode.INSUFFICIENT_PERMISSIONS);
    }

    ctx.log('INFO', 'Contacting support', { recipientOrgId, subject });

    // --- Entitlement, read BEFORE the write -----------------------------------
    //
    // Read up here rather than beside the case insert because the answer decides
    // the SEVERITY this message is filed at, and the message and its case must
    // not disagree about that. A message standing at `urgent` over a case the
    // desk holds at `high` would read as the customer having declared an
    // emergency that the trail says they never got.
    //
    // DEGRADED MODE (see the client's module comment): an unavailable
    // entitlement read leaves the message in place and skips the case. Fail
    // closed on the promise, open on reachability — refusing a support message
    // because platform is down denies support exactly when the outage is ours,
    // while creating a case anyway would promise a response target nobody
    // verified was bought and freeze an unknown `level` onto the row.
    const entitlement = await fetchSupportEntitlement(orgId);
    const bySeat = Boolean(entitlement?.canOpenCase && entitlement.level);

    /**
     * THE DISJUNCTION: a contact seat OR a one-time incident.
     *
     * `SupportEntitlement.canOpenCase` has documented this shape all along —
     * "a one-time incident is a separate door" — and for a while only the first
     * half existed. An incident serves the customer who needs one answer and has
     * no support subscription, so it is tried only when there is no seat: an org
     * with contacts must never silently spend a concession it did not need.
     *
     * The consume is ATOMIC and authoritative in billing, so there is no
     * read-then-spend race. It fails CLOSED — unlike every other support read,
     * which fails open on reachability — because spending an incident is a
     * purchase decision rather than a promise: assuming one was available while
     * billing is unreachable opens a case the customer was never entitled to.
     * The MESSAGE lands either way; only the case is withheld.
     */
    // One idempotency key per submission: a consume re-sent after a lost reply,
    // and any refund of it, name the same spend.
    const incidentKey = randomUUID();
    const byIncident = !bySeat && Boolean(entitlement) && await consumeSupportIncident(orgId, incidentKey);
    const opening = bySeat || byIncident;

    /**
     * The level this case is actually owed, which is the OPENING CONTACT's and
     * not the account's.
     *
     * Premium is an upgrade applied per contact, so an account holding one
     * upgrade has one person entitled to 24x7 and everybody else on the
     * baseline. Reading the account's level here instead would hand
     * out-of-hours coverage to every contact of a one-upgrade account — the
     * strongest promise in the catalog, given away by the cheapest version of
     * it.
     *
     * Own-org scope: the upgrade follows the person in the org that nominated
     * them, and a sibling team's upgrade is not this org's to spend. Only asked
     * when the account holds the upgrade at all, so the ordinary case costs no
     * extra query.
     */
    const openerIsPremium = bySeat && entitlement!.premium
      // DEGRADES rather than throwing. `fetchSupportEntitlement` is carefully
      // written never to throw, for a reason stated in its own module comment:
      // fail closed on the PROMISE, open on REACHABILITY, because refusing a
      // support message when platform is down denies support exactly when the
      // outage is ours. This read is raw Postgres and sits BEFORE the message
      // write, so without the catch it reintroduced the same failure from the
      // other side — a database hiccup here would 500 a send that the design
      // guarantees always lands.
      //
      // The fallback is `false`, i.e. the account's baseline. Closed on the
      // promise: an upgrade we could not verify is not one we grant.
      ? await isPremiumSupportContact([orgId], userId).catch((err) => {
        ctx.log('WARN', 'Premium-contact lookup failed; opening at the baseline level', { error: errorMessage(err) });
        return false;
      })
      : false;
    /**
     * An incident-opened case has no SOLD level, because the account may hold no
     * support at all — that is the whole point of the door. `support_incident`
     * is a level of its own rather than a borrowed one: `responseTargetLabel`
     * and `SUPPORT_TARGET_MEASURES` both return nothing for an unrecognised
     * level by design, so the case correctly carries NO stated response target.
     * A concession is a promise to answer, not a promise to answer by a time.
     */
    // ALWAYS `support_incident` when the incident door opened, even when the
    // account holds a baseline it could not open against here (a team with no
    // contact of its own): borrowing the account's sold level would attach that
    // level's response target to a case nobody bought one for.
    const caseLevel = byIncident
      ? 'support_incident'
      : openerIsPremium ? 'support_premium' : entitlement?.level ?? null;

    // `urgent` is admitted only at premium, and a lower level asking for it is
    // DOWNGRADED rather than refused — the message always sends. Passing a null
    // level when no case is opening is deliberate: with no commitment to
    // protect, an outage of ours must not quietly demote someone's label.
    const { severity, downgraded } = admitCaseSeverity(
      priority ?? 'normal',
      opening ? caseLevel : null,
    );
    if (downgraded) {
      ctx.log('INFO', 'Urgent severity not admitted at this level', { level: entitlement?.level, severity });
    }

    /**
     * FAIR USE: how many cases this account has raised lately, against what its
     * contact count entitles it to.
     *
     * SOFT BY DESIGN — it never refuses. "We have stopped answering you" is not
     * a sendable message, so crossing the line raises a counter and a WARN and
     * is recorded on the audit row; acting on it is a commercial conversation,
     * not a 403. The check exists because the per-contact unit prices the
     * INTERFACE and not the LOAD: three named contacts routing a hundred
     * people's tickets blow through three contacts' worth of cases, and this is
     * the only thing in the system that notices.
     *
     * Measured against contacts BOUGHT (`limit`), not designated (`used`): an
     * account that paid for five contacts is entitled to five contacts' worth of
     * cases whether or not it has nominated them all.
     *
     * Deliberately NOT severity-weighted. Cost tracks case DURATION, which is
     * not instrumented at all — only first response is — and severity is
     * self-declared. Weighting a self-declared field would be precision theatre:
     * it would read as rigorous while being gameable in both directions, and the
     * honest statement is that this counts cases because count is what can be
     * measured.
     */
    let overAllowance = false;
    if (bySeat && entitlement!.limit > 0) {
      const perContact = config.support.caseAllowancePerContact;
      const windowDays = config.support.caseAllowanceWindowDays;
      if (perContact > 0) {
        const allowance = entitlement!.limit * perContact;
        // Own-org scope, matching where the cases live. A subtree count would
        // need the hierarchy, which this service does not have -- and the
        // allowance is a signal rather than a gate, so an under-count here
        // costs nothing but a slightly later warning.
        // Same degradation, and here the fallback is even clearer: the check is
        // ADVISORY. A counter that cannot be read must not be the reason a
        // customer's support request fails, so an error skips the check
        // entirely rather than denying the send or guessing a number. `-1`
        // cannot trip the comparison below.
        const recent = await countCasesInWindow([orgId], windowDays).catch((err) => {
          ctx.log('WARN', 'Fair-use case count unavailable; skipping the check', { error: errorMessage(err) });
          return -1;
        });
        if (recent >= allowance) {
          overAllowance = true;
          incCounter('support_cases_total', { action: 'over_allowance' });
          ctx.log('WARN', 'Support case volume is past fair use', {
            recent, allowance, contacts: entitlement!.limit, windowDays,
          });
        }
      }
    }

    const messageData: MessageInsert = {
      orgId,
      recipientOrgId: recipientOrgId.toLowerCase(),
      // Support is an org→desk conversation: never per-user targeted, never an
      // announcement, and always filed under the support channel.
      recipientUserId: null,
      messageType: 'conversation',
      channel: SUPPORT_CHANNEL,
      subject,
      content,
      // The ADMITTED severity, not the requested one, so the conversation and
      // its case carry the same number.
      priority: severity as typeof priority,
      createdBy: userId,
      updatedBy: userId,
    };

    // Whether the case step below was reached. The incident (if any) was spent
    // ABOVE, before the message insert, so a failure in the insert or the
    // attachment link — which throws out of persistAndRespond before the case
    // step runs — would otherwise keep the concession with no case to show for
    // it, exactly the loss the case-insert refund below exists to prevent.
    let caseStepReached = false;
    try {
      return await persistAndRespond(sseManager, ctx, res, {
        data: messageData,
        orgId,
        userId,
        attachmentIds,
        partialAttachmentWarning: 'Some attachments did not link',
        completed: { label: 'Support message created' },
        notification: {
          recipientOrgId,
          subject,
          targeted: false,
          senderOrgId: orgId,
          messageType: 'conversation',
        },
        afterInsert: async (message) => {
          caseStepReached = true;
          // --- Case record -------------------------------------------------------
          //
          // The message is already committed. A case is the WORKFLOW record on top of
          // it — status, ownership, the response clock — and it is created only when
          // platform confirmed, above, that the org is entitled to one.
          if (opening) {
            try {
              const supportCase = await openSupportCase({
                // The root message IS the case identity — the convention the thread
                // reader already walks.
                threadId: message.id,
                orgId,
                // Frozen at open: a mid-case downgrade must not change the promise
                // underneath someone already waiting.
                level: caseLevel!,
                severity,
                openedBy: userId,
                // Computed HERE and frozen onto the row. The business calendar is
                // deployment config, so the deadline is derived once at open against
                // the calendar in force at that moment — a later change to the working
                // week or the holiday list must not move a promise already made.
                // Premium's own measure consults no calendar at all, which is the whole
                // of its 24x7 claim.
                responseDueAt: responseDueAt(new Date(), caseLevel!),
                // Which DOOR this case came through. The store defaults it to false,
                // so omitting it here meant an incident-opened case recorded itself as
                // seat-opened — the audit row said one thing and the case row another.
                openedWithIncident: byIncident,
              });
              ctx.log('COMPLETED', 'Support case opened', {
                id: message.id, caseNumber: supportCase.displayNumber, level: caseLevel!,
              });
              // Audited because a case carries a response-time commitment: the facts a
              // dispute turns on are who raised it, when, and under which level. Safe
              // METADATA ONLY — never the body of what the customer wrote.
              recordAudit({
                action: 'support.case.open',
                actorId: actorId({ userId }),
                orgId,
                affectedOrgId: orgId,
                targetType: 'support_case',
                // The thread root id IS the case identity, so the trail and the
                // product agree on what "this case" means.
                targetId: message.id,
                details: {
                  caseNumber: supportCase.displayNumber,
                  // The CONTACT's level, plus the account baseline it was resolved
                  // against, so the trail shows both what was promised and why.
                  level: caseLevel!,
                  accountLevel: entitlement!.level!,
                  openerIsPremium,
                  // The ADMITTED severity, plus whether it was cut down. A dispute
                  // over "we said urgent" turns on exactly this pair.
                  severity,
                  severityRequested: priority ?? 'normal',
                  // Recorded so a later fair-use conversation has the case list behind
                  // it rather than a single aggregate number.
                  overAllowance,
                  // Whether this case came through the INCIDENT door rather than a
                  // contact seat, so incident usage is answerable from the cases
                  // themselves and not only from a balance delta.
                  openedWithIncident: byIncident,
                },
              });
              incCounter('support_cases_total', { action: byIncident ? 'opened_with_incident' : 'opened' });
            } catch (err) {
              // The message stands. A failed case insert must not 500 a send that
              // already succeeded — the tenant would retry and file a duplicate.
              ctx.log('ERROR', 'Support case insert failed; message kept without a case', { id: message.id, error: errorMessage(err) });
              incCounter('support_cases_total', { action: 'open_failed' });
              // GIVE THE INCIDENT BACK. It was already spent to get here, and losing a
              // concession to our own failed insert is the worst possible way to spend
              // one — the customer paid nothing for it and received nothing. Awaited
              // so the refund is attempted before the response, and itself
              // never-throwing, because failing the send to report a failed refund
              // turns one problem into two.
              if (byIncident) await refundSupportIncident(orgId, incidentKey);
            }
          } else if (entitlement && !entitlement.canOpenCase) {
            // Entitlement was READ and says no: the org has no designated contact in
            // THIS org (the allowance pools subtree-wide, ownership does not). Not an
            // error — the message is support correspondence, it just carries no
            // response target.
            ctx.log('INFO', 'No support entitlement for this org; message sent without a case', {
              id: message.id, ownOrgContacts: entitlement.ownOrgContacts, limit: entitlement.limit,
            });
            incCounter('support_cases_total', { action: 'unentitled' });
          }
          // Not an error count — a DEMAND count. Every increment is an org that
          // wanted the one thing only premium admits, which is the most direct read on
          // premium's addressable demand the system can produce.
          if (downgraded) incCounter('support_cases_total', { action: 'severity_downgraded' });
        },
        // Say it plainly when the severity was cut down. The payload already carries
        // the admitted `priority`, but a sender who typed "urgent" and hears nothing
        // will reasonably believe it was honoured — and that belief is exactly what
        // a response-time dispute is made of.
        successMessage: downgraded
          ? 'Message created. Urgent severity is available on Premium Support; this case was opened as high.'
          : 'Message created successfully',
      });
    } catch (err) {
      if (byIncident && !caseStepReached) await refundSupportIncident(orgId, incidentKey);
      throw err;
    }
  }));
}
