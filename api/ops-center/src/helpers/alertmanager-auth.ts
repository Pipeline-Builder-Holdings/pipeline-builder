// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared authentication for the server-to-server endpoints Alertmanager calls.
 *
 * These are the only non-JWT auth gates in ops-center: Alertmanager is a service,
 * not a person, so it presents a per-instance shared secret
 * (`ALERT_WEBHOOK_INSTANCES`) as a bearer token alongside an
 * `X-Alertmanager-Instance` header naming which entry to compare against.
 *
 * This lives here, extracted from the relay handler, because a SECOND endpoint
 * now needs exactly this check (PVC auto-expansion). Two copies of a
 * constant-time token comparison is precisely the kind of duplication that
 * drifts — one gets a fix the other does not — and this one guards an endpoint
 * that mutates cluster storage.
 */

import { safeEqual } from '@pipeline-builder/api-core';
import type { Request } from 'express';
import { config, type AlertWebhookInstance } from '../config/index.js';

/**
 * Every way the check refuses, keyed by the reason callers branch and log on.
 * Unconfigured is 503, not 401: nothing is wrong with the CALLER, the relay
 * simply is not set up, and a 401 would send an operator hunting for a bad
 * token that does not exist.
 */
export const ALERTMANAGER_AUTH_FAILURES = {
  'no-instances': { status: 503, message: 'Alert relay not configured' },
  'no-instance-header': { status: 401, message: 'X-Alertmanager-Instance header required' },
  'unknown-instance': { status: 401, message: 'Unauthorized' },
  'bad-token': { status: 401, message: 'Unauthorized' },
  'tenant-scoped-instance': { status: 403, message: 'This Alertmanager instance is limited to specific orgs' },
} as const satisfies Record<string, { status: 401 | 403 | 503; message: string }>;

/** Why {@link authenticateAlertmanager} refused. */
export type AlertmanagerAuthFailureReason = keyof typeof ALERTMANAGER_AUTH_FAILURES;

export type AlertmanagerAuthResult =
  | { ok: true; instance: AlertWebhookInstance }
  | { ok: false; status: 401 | 403 | 503; message: string; reason: AlertmanagerAuthFailureReason };

/**
 * What the endpoint acts on. `tenant` (the alert relay) fans one org's alerts
 * out to that org's destinations, and enforces an instance's `allowedOrgIds`
 * per alert itself. `platform` endpoints (on-call paging, Postgres rung, PVC and
 * node-disk expansion) act on shared infrastructure that belongs to no org, so
 * an instance restricted to some orgs must never reach them — otherwise
 * `allowedOrgIds`, which exists to bound a stolen token's blast radius, would
 * still let that token restart the database or page on-call.
 */
export type AlertmanagerEndpointScope = 'tenant' | 'platform';

function refuse(reason: AlertmanagerAuthFailureReason): AlertmanagerAuthResult {
  return { ok: false, ...ALERTMANAGER_AUTH_FAILURES[reason], reason };
}

/**
 * Validate the caller as a configured Alertmanager instance.
 *
 * Returns the failure as data rather than throwing so each caller chooses its
 * own response shape and logging, without any of them being able to skip the
 * check by forgetting a try/catch.
 */
export function authenticateAlertmanager(scope: AlertmanagerEndpointScope, req: Request): AlertmanagerAuthResult {
  const provided = req.headers.authorization?.replace(/^Bearer\s+/, '') || '';
  const instanceHeader = (req.headers['x-alertmanager-instance'] || '').toString();

  if (config.alertWebhook.instances.length === 0) return refuse('no-instances');
  if (!instanceHeader) return refuse('no-instance-header');
  const instance = config.alertWebhook.instances.find((i) => i.id === instanceHeader);
  if (!instance) return refuse('unknown-instance');
  // Both compared without short-circuiting, so response timing cannot reveal
  // WHICH token matched during a rotation.
  const matchesCurrent = safeEqual(provided, instance.token);
  const matchesPrevious = instance.previousToken ? safeEqual(provided, instance.previousToken) : false;
  if (!matchesCurrent && !matchesPrevious) return refuse('bad-token');
  if (scope === 'platform' && instance.allowedOrgIds && instance.allowedOrgIds.length > 0) return refuse('tenant-scoped-instance');
  return { ok: true, instance };
}
