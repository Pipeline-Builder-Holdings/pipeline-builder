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

/**
 * The plugin an exemption was granted for, as the step resolved when it was
 * requested: what synth must still see for the exemption to apply. Swapping the
 * step's plugin, or moving it to another version or image, under the same step
 * label voids the exemption ({@link stepExemptionPluginMismatch}).
 */
export interface StepExemptionPlugin {
  /** The plugin's name (the catalog row's `name`). */
  pluginName: string;
  /** The resolved version. */
  pluginVersion: string;
  /** The image digest the version is pinned to; null for an image-less plugin. */
  pluginDigest: string | null;
}

/** An approved, unexpired exemption as synth applies it (`GET /pipelines/:id/step-exemptions?active=true`). */
export interface ActiveStepExemption extends StepExemptionPlugin {
  id: string;
  /** The step label (`<stageName>/<alias ?? name>`, pipeline-core `pluginStepLabel`). */
  stepKey: string;
  /** For display: `publisher/name` or `name`. */
  plugin: string;
  expiresAt: string;
  requestedBy: string;
  approvedBy: string;
  approval: StepExemptionApproval;
}

/** The fields of a resolved plugin {@link stepExemptionPluginMismatch} compares. */
export interface StepExemptionResolvedPlugin {
  name: string;
  version: string;
  imageDigest?: string | null;
}

/**
 * Why `exemption` does NOT cover the plugin a step resolves to now, or null
 * when it does: the same plugin name, the same version and — when either side
 * has one — the same image digest (the digest is the strongest identity: the
 * same name and version re-pushed to another image is a different scan).
 */
export function stepExemptionPluginMismatch(exemption: StepExemptionPlugin, plugin: StepExemptionResolvedPlugin): string | null {
  if (plugin.name !== exemption.pluginName) return `the step now runs ${plugin.name}, not ${exemption.pluginName}`;
  if (plugin.version !== exemption.pluginVersion) return `the step now runs ${plugin.name}@${plugin.version}, not ${exemption.pluginVersion}`;
  const digest = plugin.imageDigest ?? null;
  if (digest !== exemption.pluginDigest) {
    return `the step's image is now ${digest ?? 'none'}, not ${exemption.pluginDigest ?? 'none'}`;
  }
  return null;
}

/** One exemption as the routes answer it (`GET /pipelines/:id/step-exemptions`, `GET /pipelines/step-exemptions`). */
export interface StepExemptionView extends StepExemptionPlugin {
  id: string;
  pipelineId: string;
  stepKey: string;
  plugin: string;
  reason: string;
  /** The stored status, except a lapsed pending/approved one reads `expired`. */
  status: StepExemptionStatus;
  /** Approved and unexpired now. */
  active: boolean;
  expiresAt: string;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  approval: StepExemptionApproval | null;
  rejectionReason: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
}

/** How long before its expiry the requester is told an approved exemption lapses soon. */
export const STEP_EXEMPTION_EXPIRY_WARN_HOURS = 48;

/**
 * The runtime gate an exempted step's build carries: its commands run as
 * non-blocking only while the build's clock is before this epoch second. Past
 * it the step fails on its first failing command with that command's exit
 * code, like an unexempted security step — so a retried older execution, or
 * one that waited at a manual approval past the expiry, can't pass on an
 * exemption that has lapsed.
 */
export const STEP_EXEMPTION_UNTIL_ENV = 'EXEMPT_UNTIL';
