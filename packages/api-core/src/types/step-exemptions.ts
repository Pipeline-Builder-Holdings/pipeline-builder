// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemptions: the break-glass for a failing security step.
 *
 * A security plugin's step always fails the pipeline (FAIL_ONLY_PLUGIN_CATEGORIES).
 * When a team must ship past a finding, it asks to exempt ONE step of ONE
 * pipeline for at most {@link STEP_EXEMPTION_MAX_DAYS} days, with a reason. A
 * second person with `compliance:write` approves it (the two-person rule). The
 * one exception: the sole member of a single-seat account may approve their own
 * request ({@link soleMemberApprovalProblem}), recorded as such. While it is
 * approved and unexpired, synth runs that step as non-blocking and says so; the
 * scan still runs and uploads its report.
 */

/** Lifecycle of an exemption. `expired` is set when a lapsed approval is superseded. */
export const STEP_EXEMPTION_STATUSES = ['pending', 'approved', 'rejected', 'revoked', 'expired'] as const;
export type StepExemptionStatus = typeof STEP_EXEMPTION_STATUSES[number];

/** How an approval was given. */
export const STEP_EXEMPTION_APPROVALS = ['two_person', 'sole_member'] as const;
export type StepExemptionApproval = typeof STEP_EXEMPTION_APPROVALS[number];

/** The longest an exemption may run: a break-glass is short. */
export const STEP_EXEMPTION_MAX_DAYS = 14;
/** The reason a requester must give, in characters. */
export const STEP_EXEMPTION_REASON_MIN = 10;
export const STEP_EXEMPTION_REASON_MAX = 2000;

/** The account facts platform answers for the sole-member rule (`platform.orgApprovalContext`). */
export interface OrgApprovalContext {
  /** The account's seat limit (`-1` unlimited). */
  seatLimit: number;
  /** Distinct active members across the account and its teams, plus pending invitations. */
  seatsUsed: number;
  /** Teams under the account. */
  teams: number;
}

/**
 * Why the requester may NOT approve their own exemption, or null when they may:
 * only an org admin who is the sole member of a single-seat account (seat limit
 * 1, one seat used — so no pending invitation either — and no teams). On such
 * an account a second approver cannot exist, so the two-person rule could
 * never be met; everywhere else it holds.
 */
export function soleMemberApprovalProblem(ctx: OrgApprovalContext, approverIsAdmin: boolean): string | null {
  if (!approverIsAdmin) return 'Only an organization admin can approve their own request, and only as the sole member of a single-seat account.';
  if (ctx.seatLimit !== 1) return 'A second person must approve: this account has room for more than one member. Invite someone with compliance approval rights.';
  if (ctx.teams > 0) return 'A second person must approve: this account has teams.';
  if (ctx.seatsUsed !== 1) return 'A second person must approve: this account has another member or a pending invitation.';
  return null;
}

/** An approved, unexpired exemption as synth applies it (`GET /pipelines/:id/step-exemptions?active=true`). */
export interface ActiveStepExemption {
  id: string;
  /** The step label (`<stageName>/<alias ?? name>`, pipeline-core `pluginStepLabel`). */
  stepKey: string;
  plugin: string;
  expiresAt: string;
  requestedBy: string;
  approvedBy: string;
  approval: StepExemptionApproval;
}
