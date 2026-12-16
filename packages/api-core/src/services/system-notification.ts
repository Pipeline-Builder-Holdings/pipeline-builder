// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createSafeClient } from './http-client.js';
import { serviceIdentity } from './service-keys.js';
import { callInternal } from '../contracts/call.js';
import { MESSAGE_INTERNAL, RECALL_MAX_IDS } from '../contracts/message.js';
import { getServiceAuthHeader } from '../middleware/service-tokens.js';
import type { ServiceConfig } from '../types/common.js';
import type { MessagePriority } from '../types/wire-vocabulary.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage } from '../utils/response.js';
import { serviceEndpoint } from '../utils/service-registry.js';

const logger = createLogger('system-notification');

/** The message service's service-to-service notification route (`MESSAGE_INTERNAL.notify`). */
export const SYSTEM_NOTIFY_PATH = MESSAGE_INTERNAL.notify.path;

/** A SYSTEM-authored in-app message for a recipient org, optionally one user. */
export interface SystemNotification {
  recipientOrgId: string;
  recipientUserId?: string;
  subject: string;
  content: string;
  priority?: MessagePriority;
}

/**
 * Drop a SYSTEM-authored message into a recipient org's inbox via the message
 * service's internal notify route (which also pushes the real-time SSE ping).
 * Authenticates with this process's signed service token, scoped to the
 * recipient org.
 *
 * REPORTS whether the message was persisted: true only on a 2xx. Never throws —
 * an unreachable service or a refusal is logged and returns false, so a caller
 * whose non-delivery costs something (a retried reminder, a notification log)
 * can act on it.
 */
export async function sendSystemNotification(
  notification: SystemNotification,
  opts: { service?: ServiceConfig; serviceName?: string } = {},
): Promise<boolean> {
  return (await postSystemNotification(notification, opts)).delivered;
}

/**
 * {@link sendSystemNotification}, also answering the new message's id, for a
 * caller that may need to take the notice back later (billing recalling a
 * withdrawn offer's notice). `id` is null when the message was not persisted,
 * or when a 2xx came back without a readable `{ id }`.
 */
export async function postSystemNotification(
  notification: SystemNotification,
  opts: { service?: ServiceConfig; serviceName?: string } = {},
): Promise<{ delivered: boolean; id: string | null }> {
  try {
    const client = createSafeClient(opts.service ?? serviceEndpoint('message'));
    // The contract validates (and normalizes) the body before it is sent; a
    // notification it rejects throws here and reads as not delivered below.
    const result = await callInternal(client, MESSAGE_INTERNAL.notify, {
      body: notification,
      options: {
        headers: {
          authorization: getServiceAuthHeader({
            serviceName: opts.serviceName ?? serviceIdentity(),
            orgId: notification.recipientOrgId,
            role: 'member',
          }),
        },
      },
    });
    // Any 2xx means the row was persisted — an unreadable `{ id }` does not
    // undo that. The safe client resolves null (`unreachable`) on a transport
    // failure rather than throwing.
    if (result.ok) return { delivered: true, id: result.data.id };
    if (result.reason === 'invalid-response') return { delivered: true, id: null };
    logger.warn('System notification not delivered', {
      recipientOrgId: notification.recipientOrgId,
      statusCode: result.reason === 'status' ? result.status : 'unreachable',
    });
    return { delivered: false, id: null };
  } catch (err) {
    logger.warn('System notification failed', { recipientOrgId: notification.recipientOrgId, error: errorMessage(err) });
    return { delivered: false, id: null };
  }
}

/**
 * Take SYSTEM notifications back out of one org's inbox
 * (`MESSAGE_INTERNAL.recallNotifications`). Batched at {@link RECALL_MAX_IDS}.
 * Answers how many were removed; never throws (a failed recall leaves a stale
 * notice, which the notification age-out still removes in time).
 */
export async function recallSystemNotifications(
  recipientOrgId: string,
  ids: readonly string[],
  opts: { service?: ServiceConfig; serviceName?: string } = {},
): Promise<number> {
  if (ids.length === 0) return 0;
  const client = createSafeClient(opts.service ?? serviceEndpoint('message'));
  let recalled = 0;
  for (let i = 0; i < ids.length; i += RECALL_MAX_IDS) {
    try {
      const result = await callInternal(client, MESSAGE_INTERNAL.recallNotifications, {
        body: { recipientOrgId, ids: ids.slice(i, i + RECALL_MAX_IDS) },
        options: {
          headers: {
            authorization: getServiceAuthHeader({ serviceName: opts.serviceName ?? serviceIdentity(), orgId: recipientOrgId, role: 'member' }),
          },
        },
      });
      if (result.ok) recalled += result.data.recalled;
      else logger.warn('System notification recall refused', { recipientOrgId, statusCode: result.reason === 'status' ? result.status : result.reason });
    } catch (err) {
      logger.warn('System notification recall failed', { recipientOrgId, error: errorMessage(err) });
    }
  }
  return recalled;
}
