// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** What every send route (send / support / reply) shares: the limiter and the insert-to-201 tail. */

import { errorMessage, sendSuccess } from '@pipeline-builder/api-core';
import { incCounter, rateLimitByOrg, type RequestContext, type SSEManager } from '@pipeline-builder/api-server';
import type { schema } from '@pipeline-builder/pipeline-data';
import type { RequestHandler, Response } from 'express';
import { attachmentService } from './attachment-service.js';
import { messageService } from './message-service.js';
import { config } from '../config.js';
import { notifyNewMessage, senderReadBy, type NewMessageNotification } from '../helpers/new-message.js';
import { enrichOneWithOrgNames } from '../helpers/org-names.js';

type MessageInsert = typeof schema.message.$inferInsert;
type Message = typeof schema.message.$inferSelect;

/** Reserved channel every support-contact message is filed under, so system-org
 *  readers can filter the support desk out of the rest of their inbox. */
export const SUPPORT_CHANNEL = 'support';
/** Per-org send limiter — a single org can't flood messages/replies (each one
 *  fans out over SSE + writes rows). Shared across send + reply. Env-overridable.
 *  Verified service principals are exempt; unauthenticated falls back to per-IP. */
export const sendLimiter: RequestHandler = rateLimitByOrg({
  name: 'message-send',
  max: config.send.rateMax,
  windowMs: config.send.rateWindowMs,
  message: 'Too many messages sent, please slow down.',
});

/** Everything the shared persist tail needs beyond the row itself. */
interface PersistOptions {
  /** The row to insert. */
  data: MessageInsert;
  /** Tenant + author, used for the attachment-link ownership check. */
  orgId: string;
  userId: string;
  /** Pre-uploaded attachment ids the client asked to attach, if any. */
  attachmentIds?: string[];
  /** WARN line when fewer attachments linked than were requested. */
  partialAttachmentWarning: string;
  /** COMPLETED log line + its structured fields (`id` is added here). */
  completed: { label: string; details?: Record<string, unknown> };
  /** SSE payload, minus `messageId` — only known after the insert. */
  notification: Omit<NewMessageNotification, 'messageId'>;
  /**
   * The route's own work on the durable row, after the attachments link and
   * before the COMPLETED log, the metric and the ping: POST / audits an
   * announcement, POST /support opens the case, a reply stamps first response.
   * Awaited, and each route's hook owns its own failure handling — the message
   * is already committed, so nothing here may fail the send.
   */
  afterInsert?: (message: Message) => Promise<void> | void;
  /** Human-readable text on the 201. */
  successMessage: string;
}

/**
 * The tail every send route shares: insert the row, link the caller's
 * pre-uploaded attachments, run the route's own `afterInsert`, log COMPLETED,
 * count the domain metric, push the real-time NEW_MESSAGE ping, and answer 201
 * with the org-name-enriched row.
 *
 * All three send routes (send / support / reply) go through it, because every
 * copy of this tail had to remember the SAME two easily-forgotten steps — the
 * `message_events_total` counter and the SSE notify. A send route that skipped
 * either would leave the metric silently under-counting and the recipient's
 * inbox not refreshing, with nothing failing to say so.
 *
 * Attachment linking is deliberately non-fatal: only the caller's own
 * still-pending uploads link (enforced in the service), so a mismatch means the
 * client sent a bogus / foreign / already-linked id. The message stands with
 * whatever validly linked, and the shortfall is logged.
 */
export async function persistAndRespond(
  sseManager: SSEManager,
  ctx: RequestContext,
  res: Response,
  opts: PersistOptions,
): Promise<void> {
  // The sender has read what it just wrote (see `senderReadBy`) — stamped here
  // so no send route can forget it.
  const message = await messageService.create(
    { ...opts.data, readBy: senderReadBy(opts.data.orgId ?? opts.orgId, opts.data.recipientOrgId) },
    opts.userId,
  );

  if (opts.attachmentIds?.length) {
    const linked = await attachmentService.linkToMessage(opts.attachmentIds, message.id, opts.orgId, opts.userId);
    if (linked.length !== opts.attachmentIds.length) {
      ctx.log('WARN', opts.partialAttachmentWarning, { requested: opts.attachmentIds.length, linked: linked.length });
    }
  }

  await opts.afterInsert?.(message);

  ctx.log('COMPLETED', opts.completed.label, { id: message.id, ...opts.completed.details });

  // Domain metric — a message row was created. Tagged by action only to keep
  // label cardinality bounded (no orgId/messageId).
  incCounter('message_events_total', { action: 'created' });

  notifyNewMessage(
    sseManager,
    { ...opts.notification, messageId: message.id },
    (err) => ctx.log('WARN', 'Failed to send SSE notification', { error: errorMessage(err) }),
  );

  return sendSuccess(res, 201, await enrichOneWithOrgNames(message), opts.successMessage);
}
