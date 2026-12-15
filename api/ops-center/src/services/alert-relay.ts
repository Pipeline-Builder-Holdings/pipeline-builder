// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import type { AlertRuleSeverity } from '@pipeline-builder/api-core/wire-vocabulary';
import { schema } from '@pipeline-builder/pipeline-data';
import { recordDeliveryOutcome } from './alert-delivery-status.js';
import { alertDestinationService, deliveryTarget } from './alert-destination-service.js';
import { getNotificationChannel, plainTextBody, severityToPriority, subjectLine, toAlertSeverity, type AlertNotification } from './notification-channels.js';
import { config } from '../config/index.js';
import { isPlainObject, stringLabels } from '../helpers/alertmanager-payload.js';
import { incCounter } from '../observability/metrics.js';
import { claimDelivery, releaseDelivery } from '../utils/delivery-claim.js';

type OrgAlertDestination = typeof schema.orgAlertDestination.$inferSelect;
type Alert = AlertmanagerWebhook['alerts'][number];
type DeliveryOutcome = 'delivered' | 'failed' | 'skipped';

const logger = createLogger('alert-relay');

/** Alertmanager v2 webhook payload  minimal subset we depend on. */
export interface AlertmanagerWebhook {
  version: '4';
  groupKey: string;
  status: 'firing' | 'resolved';
  receiver: string;
  groupLabels: Record<string, string>;
  commonLabels: Record<string, string>;
  commonAnnotations: Record<string, string>;
  alerts: Array<{
    status: 'firing' | 'resolved';
    labels: Record<string, string>;
    annotations: Record<string, string>;
    startsAt: string;
    endsAt: string;
    generatorURL?: string;
    fingerprint?: string;
  }>;
}

/** Fan-out timeout for a single destination POST (see config.observability). */
const DELIVERY_TIMEOUT_MS = config.observability.alertDeliveryTimeoutMs;

/**
 * Deliveries in flight at once. Sequential delivery made a large group (a
 * cluster-wide incident across many orgs) take alerts × destinations × timeout,
 * past Alertmanager's own webhook timeout — which then re-sent the whole group.
 */
export const RELAY_CONCURRENCY = 8;

/** Run `fn` over `items`, at most `limit` at a time. */
async function forEachBounded<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * The claim key for one delivery: the alert EPISODE (fingerprint + status +
 * startsAt — Alertmanager keeps the fingerprint across a resolve and re-fire
 * but gives the new episode a fresh startsAt) on one destination. Null for an
 * alert with no fingerprint, which is then delivered on every attempt.
 */
function episodeKey(alert: Alert): string | null {
  return alert.fingerprint ? `${alert.fingerprint}:${alert.status}:${alert.startsAt}` : null;
}

/**
 * Receive an Alertmanager webhook and forward each alert to every matching
 * destination registered for its `org_id` label. Deliveries run
 * {@link RELAY_CONCURRENCY} at a time, each with a bounded timeout; a failure
 * doesn't abort the rest of the fan-out.
 *
 * Each (alert episode, destination) delivery is CLAIMED first (Redis, shared by
 * the replicas): kept on success, given back on failure. So when the controller
 * answers 503 for a partial failure and Alertmanager retries the group, the
 * retry delivers only what is still missing — on every channel, not just email.
 *
 * Returns `{ delivered, skipped, failed }`; `skipped` includes deliveries an
 * earlier attempt already made.
 */
export async function relayWebhook(payload: AlertmanagerWebhook): Promise<{
  delivered: number;
  skipped: number;
  failed: number;
}> {
  let delivered = 0;
  let skipped = 0;
  let failed = 0;
  const jobs: Array<{ d: OrgAlertDestination; alert: Alert }> = [];

  for (const raw of payload.alerts) {
    // The controller checks only that `alerts` is an array. A malformed entry is
    // skipped, never thrown on: a throw 500s the webhook and Alertmanager
    // re-sends the whole group, duplicating what was already delivered.
    if (!isPlainObject(raw) || !isPlainObject(raw.labels)) {
      skipped++;
      logger.warn('Skipping malformed alert (no labels object)');
      continue;
    }
    // Labels are read as strings downstream (org_id keys a DB lookup), so any
    // non-string value is dropped rather than trusted.
    const alert: Alert = {
      ...raw,
      labels: stringLabels(raw.labels),
      annotations: isPlainObject(raw.annotations) ? raw.annotations : {},
    } as Alert;
    const orgId = alert.labels.org_id;
    if (!orgId) {
      // Platform-wide alert that shouldn't have hit this relay  Alertmanager
      // routing should have sent it to the ops-team Slack receiver. Count
      // as skipped + log; helps catch a routing bug if it ever happens.
      skipped++;
      logger.debug('Skipping alert without org_id', { alertname: alert.labels.alertname });
      continue;
    }

    // Delivery tier on the destination ladder: anything below critical
    // (`info` included) reaches the warning-floor destinations.
    const tier: AlertRuleSeverity = toAlertSeverity(alert.labels.severity) === 'critical' ? 'critical' : 'warning';
    let destinations: OrgAlertDestination[] = [];
    try {
      destinations = await alertDestinationService.findForDelivery(orgId, tier);
    } catch (err) {
      // DB lookup failed  surfacing this in the response so the operator
      // knows their org's alerts aren't being delivered. The alert is still
      // visible in the in-cluster Alertmanager UI / our /alerts page.
      failed++;
      logger.warn('Destination lookup failed', { orgId, error: errorMessage(err) });
      continue;
    }

    if (destinations.length === 0) {
      skipped++;
      continue;
    }

    for (const d of destinations) jobs.push({ d, alert });
  }

  await forEachBounded(jobs, RELAY_CONCURRENCY, async ({ d, alert }) => {
    const outcome = await deliverClaimed(d, alert);
    if (outcome === 'delivered') delivered++;
    else if (outcome === 'skipped') skipped++;
    else failed++;
  });

  return { delivered, skipped, failed };
}

/** Claim, deliver, and keep the claim only when the delivery went out. */
async function deliverClaimed(d: OrgAlertDestination, alert: Alert): Promise<DeliveryOutcome> {
  const episode = episodeKey(alert);
  const claimKey = episode ? `${episode}:${d.id}` : null;
  if (claimKey && !(await claimDelivery(claimKey, config.observability.alertDeliveryDedupeTtlMs))) {
    incCounter('alert_notification_delivery', { channel: d.channel, result: 'duplicate' });
    return 'skipped';
  }
  const outcome = await deliverOne(d, alert).catch((err) => {
    logger.warn('Destination delivery threw', {
      destinationId: d.id, channel: d.channel, error: errorMessage(err),
    });
    return 'failed' as DeliveryOutcome;
  });
  if (claimKey && outcome !== 'delivered') await releaseDelivery(claimKey);
  return outcome;
}

/** Map an Alertmanager alert + destination onto the transport-agnostic message. */
function toNotificationMessage(d: OrgAlertDestination, alert: Alert): AlertNotification {
  const severity = toAlertSeverity(alert.labels.severity);
  const base = {
    severity,
    status: alert.status,
    timestamp: alert.startsAt,
    title: alert.labels.alertname ?? 'Alert',
    summary: alert.annotations.summary ?? '',
    detail: alert.annotations.description,
    labels: alert.labels,
  };
  return {
    ...base,
    recipientOrgId: d.orgId,
    subject: subjectLine(base),
    body: plainTextBody(base),
    priority: severityToPriority(severity),
    messageType: 'announcement',
    payload: alert, // generic `webhook` channel forwards this unchanged
    // Per status: Alertmanager keeps one fingerprint for an alert's whole life,
    // so keyed on it alone the email dedupe window swallowed the RESOLVED mail
    // sent soon after the FIRING one. Retries of the same episode still dedupe.
    // startsAt too: a resolve then a re-fire keeps the fingerprint but starts a
    // new episode, which must page again.
    dedupeKey: episodeKey(alert) ?? undefined,
  };
}

/**
 * Deliver one alert to one destination via its channel adapter. Owns the
 * cross-cutting concerns — the bounded-timeout AbortController and outcome
 * logging — and delegates the transport to the channel. Returns the outcome
 * so the relay can tally delivered / skipped / failed.
 */
async function deliverOne(d: OrgAlertDestination, alert: Alert): Promise<DeliveryOutcome> {
  const channel = getNotificationChannel(d.channel);
  if (!channel) {
    logger.warn('Unknown alert destination channel', { destinationId: d.id, channel: d.channel });
    incCounter('alert_notification_delivery', { channel: d.channel, result: 'failed' });
    await recordDeliveryOutcome(d, { ok: false, kind: 'unknown-channel' });
    return 'failed';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
  try {
    const res = await channel.deliver(
      toNotificationMessage(d, alert),
      await deliveryTarget(d),
      controller.signal,
    );
    const result: DeliveryOutcome = res.skipped ? 'skipped' : res.ok ? 'delivered' : 'failed';
    if (result === 'failed') {
      logger.warn('Destination delivery non-ok', {
        destinationId: d.id, channel: d.channel, code: res.code, error: res.error,
      });
    } else if (result === 'skipped') {
      logger.debug('Destination delivery skipped', {
        destinationId: d.id, channel: d.channel, reason: res.error,
      });
    }
    incCounter('alert_notification_delivery', { channel: d.channel, result });
    // The org sees its own destination's health (a skip is not an attempt).
    if (result !== 'skipped') {
      await recordDeliveryOutcome(d, result === 'delivered' ? { ok: true } : { ok: false, kind: 'rejected' });
    }
    return result;
  } catch (err) {
    const timedOut = (err as { name?: string }).name === 'AbortError';
    if (timedOut) {
      logger.warn('Destination delivery timed out', { destinationId: d.id, timeoutMs: DELIVERY_TIMEOUT_MS });
    } else {
      logger.warn('Destination delivery failed', { destinationId: d.id, error: errorMessage(err) });
    }
    incCounter('alert_notification_delivery', { channel: d.channel, result: 'failed' });
    await recordDeliveryOutcome(d, { ok: false, kind: timedOut ? 'timeout' : 'unreachable' });
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}
