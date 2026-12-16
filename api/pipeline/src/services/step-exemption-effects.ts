// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What scan-step exemptions do beyond their rows (api-core
 * `types/step-exemptions.ts`, the routes in routes/step-exemption-routes.ts):
 *
 * - {@link activeStepExemptions}: the approved, unexpired exemptions synth
 *   applies — served to the user route (`?active=true`) and the deploy job's
 *   facade alike. A `sole_member` approval is re-checked against platform's
 *   seat counts on every read: once the account gains a second member, an
 *   invitation or a team, a second approver can exist, so the exemption is
 *   REVOKED (audited, by the system) and not applied. When the counts can't be
 *   read it is not applied either (fail closed) but stays, for the next read.
 * - In-app notifications (the message service's inbox): the org's approvers on
 *   a request, the requester on a decision or someone else's revoke, and the
 *   requester again {@link STEP_EXEMPTION_EXPIRY_WARN_HOURS} hours before an
 *   approval lapses (the leader-locked {@link startStepExemptionExpiryWarnings}
 *   sweep, warned once per exemption). In-app only, like compliance exemptions:
 *   no approval flow on the platform sends email.
 * - Counters: `step_exemption_requested_total`, `step_exemption_approved_total`
 *   (label `approval`), `step_exemption_rejected_total`,
 *   `step_exemption_revoked_total` (label `by`: `user` or `system`).
 */

import {
  callInternal,
  createLogger,
  createScheduler,
  emitCounter,
  errorMessage,
  getServiceAuthHeader,
  InternalHttpClient,
  leaderLockKey,
  PLATFORM_INTERNAL,
  recordAudit,
  sendSystemNotification,
  serviceEndpoint,
  serviceIdentity,
  soleMemberApprovalProblem,
  STEP_EXEMPTION_EXPIRY_WARN_HOURS,
  SYSTEM_ACTOR_ID,
  SYSTEM_ORG_ID,
  type ActiveStepExemption,
  type OrgApprovalContext,
  type Scheduler,
  type SystemNotification,
} from '@pipeline-builder/api-core';
import { runWithTenantContext, type PipelineStepExemption } from '@pipeline-builder/pipeline-data';
import { stepExemptionStore } from './step-exemption-store.js';
import { HOUR_MS } from '../helpers/time.js';

const logger = createLogger('step-exemptions');

// -- platform's seat counts (the sole-member rule) ---------------------------------

export type ApprovalContextFetch = (orgId: string) => Promise<OrgApprovalContext>;

/** platform's `GET /internal/approvals/:orgId/context`. Throws when it can't answer (the caller fails closed). */
const fetchApprovalContext: ApprovalContextFetch = async (orgId) => {
  const client = new InternalHttpClient(serviceEndpoint('platform'));
  const res = await callInternal(client, PLATFORM_INTERNAL.orgApprovalContext, {
    params: { orgId },
    options: { headers: { Authorization: getServiceAuthHeader({ serviceName: serviceIdentity(), orgId: SYSTEM_ORG_ID, role: 'member' }) } },
  });
  if (res.ok) return res.data;
  throw new Error(`approval context lookup failed (${res.reason === 'status' ? `HTTP ${res.status}` : res.reason})`);
};

let approvalContextFetch: ApprovalContextFetch = fetchApprovalContext;

/** The account's seat counts, as the sole-member rule reads them. */
export function approvalContext(orgId: string): Promise<OrgApprovalContext> {
  return approvalContextFetch(orgId);
}

export function setApprovalContextFetchForTests(fetch: ApprovalContextFetch | null): void {
  approvalContextFetch = fetch ?? fetchApprovalContext;
}

// -- notifications -----------------------------------------------------------------

type Notify = (n: SystemNotification) => Promise<boolean>;
let notify: Notify = (n) => sendSystemNotification(n);

export function setStepExemptionNotifyForTests(fn: Notify | null): void {
  notify = fn ?? ((n) => sendSystemNotification(n));
}

/** Fire-and-forget for the routes: a notice never fails the write it follows. */
function send(n: SystemNotification): void {
  void notify(n).catch((err) => logger.warn('Step exemption notice failed', { error: errorMessage(err) }));
}

const day = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/** The approvers (everyone with `compliance:write` reads the org inbox): a request waits for a second person. */
export function notifyRequested(row: PipelineStepExemption, pipelineName: string): void {
  send({
    recipientOrgId: row.orgId,
    priority: 'high',
    subject: `Scan-step exemption requested: ${row.stepKey}`,
    content: `A scan-step exemption was requested for step "${row.stepKey}" (${row.plugin}@${row.pluginVersion}) of pipeline "${pipelineName}", `
      + `until ${day(row.expiresAt)}. While approved, that security step's failure does not stop the pipeline.\n\n`
      + 'Someone other than the requester with compliance approval rights must approve or reject it: Compliance > Settings > Scan-step exemptions, '
      + 'or the pipeline\'s Plugin security tab.',
  });
}

/** The requester: their request was approved or rejected. */
export function notifyDecided(row: PipelineStepExemption, pipelineName: string): void {
  const approved = row.status === 'approved';
  send({
    recipientOrgId: row.orgId,
    recipientUserId: row.requestedBy,
    priority: approved ? 'normal' : 'high',
    subject: `Scan-step exemption ${approved ? 'approved' : 'rejected'}: ${row.stepKey}`,
    content: approved
      ? `Your exemption for step "${row.stepKey}" of pipeline "${pipelineName}" was approved${row.approval === 'sole_member' ? ' (as the sole member of the account)' : ''}. `
        + `From the pipeline's next run until ${day(row.expiresAt)}, that scan's failure does not stop the pipeline.`
      : `Your exemption for step "${row.stepKey}" of pipeline "${pipelineName}" was rejected${row.rejectionReason ? `: ${row.rejectionReason}` : '.'} `
        + 'The step keeps blocking the pipeline when its scan fails.',
  });
}

/** The requester: someone else (or the system) revoked their exemption. */
export function notifyRevoked(row: PipelineStepExemption, pipelineName: string, why: string): void {
  if (row.revokedBy === row.requestedBy) return;
  send({
    recipientOrgId: row.orgId,
    recipientUserId: row.requestedBy,
    priority: 'high',
    subject: `Scan-step exemption revoked: ${row.stepKey}`,
    content: `Your exemption for step "${row.stepKey}" of pipeline "${pipelineName}" was revoked (${why}). `
      + 'The step blocks the pipeline again from its next run; executions already running keep it until its expiry at the latest.',
  });
}

// -- metrics -----------------------------------------------------------------------

export const stepExemptionMetrics = {
  requested: () => emitCounter('step_exemption_requested_total'),
  approved: (approval: string) => emitCounter('step_exemption_approved_total', { approval }),
  rejected: () => emitCounter('step_exemption_rejected_total'),
  revoked: (by: 'user' | 'system') => emitCounter('step_exemption_revoked_total', { by }),
};

// -- the active read ---------------------------------------------------------------

/** An approved, unexpired exemption as synth applies it. */
function activeView(row: PipelineStepExemption): ActiveStepExemption {
  return {
    id: row.id,
    stepKey: row.stepKey,
    plugin: row.plugin,
    pluginName: row.pluginName,
    pluginVersion: row.pluginVersion,
    pluginDigest: row.pluginDigest,
    expiresAt: row.expiresAt.toISOString(),
    requestedBy: row.requestedBy,
    approvedBy: row.decidedBy ?? '',
    approval: row.approval ?? 'two_person',
  };
}

/**
 * Re-check each `sole_member` approval among `rows` against the account's seat
 * counts NOW, and answer the rows that still hold. One that no longer holds (a
 * second member, an invitation or a team since) is revoked by the system;
 * when the counts can't be read, every sole-member row is left out (fail closed).
 */
export async function recheckSoleMemberApprovals(orgId: string, rows: PipelineStepExemption[], now: Date, pipelineName: string): Promise<PipelineStepExemption[]> {
  const solo = rows.filter((r) => r.status === 'approved' && r.approval === 'sole_member');
  if (solo.length === 0) return rows;
  let seats: OrgApprovalContext;
  try {
    seats = await approvalContext(orgId);
  } catch (err) {
    logger.warn('Approval context unavailable; sole-member exemptions not applied', { orgId, error: errorMessage(err) });
    return rows.filter((r) => !solo.includes(r));
  }
  // The approver was an admin when it was granted; what can change is the account.
  const problem = soleMemberApprovalProblem(seats, true);
  if (!problem) return rows;
  for (const row of solo) {
    const revoked = await stepExemptionStore().revoke(orgId, row.pipelineId, row.id, SYSTEM_ACTOR_ID, now);
    if (!revoked) continue;
    stepExemptionMetrics.revoked('system');
    recordAudit({
      action: 'pipeline.step_exemption.revoke',
      actorId: SYSTEM_ACTOR_ID,
      orgId,
      targetType: 'pipeline_step_exemption',
      targetId: row.id,
      details: { pipelineId: row.pipelineId, stepKey: row.stepKey, plugin: row.plugin, expiresAt: row.expiresAt.toISOString(), requester: row.requestedBy, trigger: 'sole_member_lapsed', seats },
    });
    notifyRevoked(revoked, pipelineName, 'the account is no longer single-member, so a second person must approve it');
  }
  return rows.filter((r) => !solo.includes(r));
}

/** The pipeline's exemptions synth applies at `now` (sole-member approvals re-checked). */
export async function activeStepExemptions(orgId: string, pipelineId: string, now: Date, pipelineName: string): Promise<ActiveStepExemption[]> {
  const rows = await stepExemptionStore().active(orgId, pipelineId, now);
  return (await recheckSoleMemberApprovals(orgId, rows, now, pipelineName)).map(activeView);
}

// -- the expiring-soon sweep -------------------------------------------------------

/**
 * Tell each requester, once, that their approved exemption lapses within
 * {@link STEP_EXEMPTION_EXPIRY_WARN_HOURS} hours. Stamped only after the inbox
 * ACCEPTED the notice, so a message-service outage retries next tick. Runs as
 * the system (every org). Returns how many were warned.
 */
export async function warnExpiringStepExemptions(now: Date = new Date()): Promise<number> {
  const horizon = new Date(now.getTime() + STEP_EXEMPTION_EXPIRY_WARN_HOURS * HOUR_MS);
  const due = await stepExemptionStore().dueForExpiryWarning(now, horizon);
  let warned = 0;
  for (const row of due) {
    const delivered = await notify({
      recipientOrgId: row.orgId,
      recipientUserId: row.requestedBy,
      priority: 'high',
      subject: `Scan-step exemption expires soon: ${row.stepKey}`,
      content: `Your exemption for step "${row.stepKey}" (${row.plugin}) expires at ${day(row.expiresAt)}. `
        + 'From then the step blocks the pipeline again when its scan fails, including in executions already running. '
        + 'Fix the finding before then, or request a new exemption once this one lapses (a second person approves it).',
    });
    if (!delivered) {
      logger.warn('Step exemption expiry notice not delivered; will retry next sweep', { orgId: row.orgId, id: row.id });
      continue;
    }
    if (await stepExemptionStore().markExpiryWarned(row.orgId, row.id, now)) warned += 1;
  }
  return warned;
}

/** Start the hourly leader-locked expiring-soon sweep. */
export function startStepExemptionExpiryWarnings(): Scheduler {
  const scheduler = createScheduler({
    name: 'step-exemption-expiry-warnings',
    intervalMs: HOUR_MS,
    startupDelayMs: 60_000,
    lock: { key: leaderLockKey('pipeline', 'step-exemption-expiry'), ttlMs: 10 * 60_000 },
    run: async () => {
      await runWithTenantContext({ isSuperAdmin: true }, () => warnExpiringStepExemptions(new Date()));
    },
  });
  scheduler.start();
  return scheduler;
}
