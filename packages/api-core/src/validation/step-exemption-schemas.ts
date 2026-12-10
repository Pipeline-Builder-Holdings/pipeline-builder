// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Request bodies of the scan-step exemption routes (`/pipelines/:id/step-exemptions`). */

import { z } from 'zod';
import { STEP_EXEMPTION_MAX_DAYS, STEP_EXEMPTION_REASON_MAX, STEP_EXEMPTION_REASON_MIN } from '../types/step-exemptions.js';

/** Ask to exempt one security step: which step, why, and for how many days. */
export const StepExemptionRequestSchema = z.object({
  /** The step label, `<stageName>/<alias ?? name>`. */
  stepKey: z.string().trim().min(1).max(255),
  reason: z.string().trim()
    .min(STEP_EXEMPTION_REASON_MIN, `reason must be at least ${STEP_EXEMPTION_REASON_MIN} characters`)
    .max(STEP_EXEMPTION_REASON_MAX, `reason must be at most ${STEP_EXEMPTION_REASON_MAX} characters`),
  days: z.number().int().min(1).max(STEP_EXEMPTION_MAX_DAYS, `days must be at most ${STEP_EXEMPTION_MAX_DAYS}`),
}).strict();
export type StepExemptionRequest = z.infer<typeof StepExemptionRequestSchema>;

/** Approve or reject a pending request. */
export const StepExemptionReviewSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  rejectionReason: z.string().trim().max(STEP_EXEMPTION_REASON_MAX).optional(),
}).strict();
export type StepExemptionReview = z.infer<typeof StepExemptionReviewSchema>;
