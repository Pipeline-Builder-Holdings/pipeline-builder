// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which 400 a refused pipeline or template save answers with. Pure (no data
 * access), so the routes and the contract check share one rule.
 */

import { ErrorCode } from '@pipeline-builder/api-core';

import type { StepContractViolation } from './plugin-contract-check.js';

/**
 * The run-policy refusals: what a security step may not be told to do — run as
 * `warn` / `ignore`, or scan with a threshold weaker than its plugin's floor.
 */
export const RUN_POLICY_CODES = ['FAILURE_BEHAVIOR_NOT_ALLOWED', 'SCAN_THRESHOLD_BELOW_FLOOR'] as const;
export type RunPolicyCode = typeof RUN_POLICY_CODES[number];

/** Is `v` a run-policy refusal (not an unmet contract or an unresolvable plugin)? */
export const isRunPolicyRefusal = (v: Pick<StepContractViolation, 'refusal'>): boolean =>
  (RUN_POLICY_CODES as readonly string[]).includes(v.refusal?.code ?? '');

/**
 * The 400's code for a save refused with `violations`: the run-policy code
 * when every refusal is that one kind, else TEMPLATE_CONTRACT_VIOLATION.
 */
export function contractRefusalCode(violations: ReadonlyArray<Pick<StepContractViolation, 'refusal'>>): ErrorCode {
  const codes = new Set(violations.map((v) => v.refusal?.code));
  if (codes.size === 1 && codes.has('FAILURE_BEHAVIOR_NOT_ALLOWED')) return ErrorCode.FAILURE_BEHAVIOR_NOT_ALLOWED;
  if (codes.size === 1 && codes.has('SCAN_THRESHOLD_BELOW_FLOOR')) return ErrorCode.SCAN_THRESHOLD_BELOW_FLOOR;
  return ErrorCode.TEMPLATE_CONTRACT_VIOLATION;
}
