// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemptions as the dashboard reads them: the break-glass for a
 * failing security step (api-core `types/step-exemptions.ts`, the pipeline
 * service's `/pipelines/:id/step-exemptions` and `/pipelines/step-exemptions`).
 *
 * A security plugin's step always fails its pipeline. To ship past a finding, a
 * person with `pipelines:write` asks to exempt ONE step of ONE pipeline for at
 * most {@link STEP_EXEMPTION_MAX_DAYS} days, with a reason; a DIFFERENT person
 * with `compliance:write` approves it (an MFA session and a step-up). While it
 * is approved and unexpired, the step runs but does not stop the pipeline.
 */

/** The longest an exemption may run, in days (the server refuses more). */
export const STEP_EXEMPTION_MAX_DAYS = 14;
/** The reason a requester must give, in characters. */
export const STEP_EXEMPTION_REASON_MIN = 10;
export const STEP_EXEMPTION_REASON_MAX = 2000;

export type StepExemptionStatus = 'pending' | 'approved' | 'rejected' | 'revoked' | 'expired';
type StepExemptionApproval = 'two_person' | 'sole_member';

/** One exemption (`GET /pipelines/:id/step-exemptions`). */
export interface StepExemptionView {
  id: string;
  pipelineId: string;
  /** The step label: `<stageName>/<alias ?? [publisher/]name>`. */
  stepKey: string;
  /** For display: `publisher/name` or `name`. */
  plugin: string;
  pluginName: string;
  pluginVersion: string;
  pluginDigest: string | null;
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

/** One row of the org-wide approver queue (`GET /pipelines/step-exemptions`). */
export interface OrgStepExemptionView extends StepExemptionView {
  pipelineName: string | null;
  project: string | null;
}

/** `POST /pipelines/:id/step-exemptions`. */
export interface StepExemptionRequestBody {
  stepKey: string;
  reason: string;
  days: number;
}

/** `PUT /pipelines/:id/step-exemptions/:exemptionId/review`. */
export interface StepExemptionReviewBody {
  decision: 'approved' | 'rejected';
  rejectionReason?: string;
}
