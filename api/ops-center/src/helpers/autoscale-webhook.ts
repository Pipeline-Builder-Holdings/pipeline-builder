// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** What the Alertmanager-driven autoscale webhooks (postgres-rung, pvc-autoexpand, node-disk-autoexpand) share. */

import { sendError, type createLogger } from '@pipeline-builder/api-core';
import type { Request, Response } from 'express';
import { authenticateAlertmanager } from './alertmanager-auth.js';
import { webhookAlerts, type WebhookAlert } from './alertmanager-payload.js';

/**
 * Authenticate the call as a platform-scoped Alertmanager instance and read its
 * alerts. Null when the request was refused: the response is already sent.
 * An unconfigured relay refuses quietly, since that is a setup state and not a
 * rejected caller.
 */
export function acceptAutoscaleWebhook(
  req: Request,
  res: Response,
  logger: ReturnType<typeof createLogger>,
  rejectedMessage: string,
): { instanceId: string; alerts: WebhookAlert[] } | null {
  const auth = authenticateAlertmanager('platform', req);
  if (!auth.ok) {
    if (auth.reason !== 'no-instances') logger.warn(rejectedMessage, { reason: auth.reason });
    sendError(res, auth.status, auth.message);
    return null;
  }
  const alerts = webhookAlerts(req.body);
  if (!alerts) {
    sendError(res, 400, 'Invalid webhook payload');
    return null;
  }
  return { instanceId: auth.instance.id, alerts };
}

/** How many results ended in each outcome, for the summary log line. */
export function countOutcomes(results: ReadonlyArray<{ outcome: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { outcome } of results) counts[outcome] = (counts[outcome] ?? 0) + 1;
  return counts;
}
