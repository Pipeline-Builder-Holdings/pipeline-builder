// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline or template save refused for a step's run policy (400
 * FAILURE_BEHAVIOR_NOT_ALLOWED / SCAN_THRESHOLD_BELOW_FLOOR, or both in a
 * TEMPLATE_CONTRACT_VIOLATION) lists each step in `details.steps[]` with its
 * props path; the builder shows each on that step's field.
 */

import { describe, it, expect } from '@jest/globals';
import { ApiError } from '@/lib/api/errors';
import { stepRefusalFieldErrors } from '@/lib/step-refusal-errors';

const refusal = (path: string, code: string, message: string) => ({ path, step: 'x', plugin: 'p', version: '1', missing: [], invalid: [], refusal: { code, reason: 'r', message } });

describe('stepRefusalFieldErrors', () => {
  it('maps failure-behavior and scan-floor refusals to the step fields', () => {
    const err = new ApiError('refused', 400, 'TEMPLATE_CONTRACT_VIOLATION', {
      steps: [
        refusal('stages[0].steps[1]', 'FAILURE_BEHAVIOR_NOT_ALLOWED', 'warn is not allowed'),
        refusal('stages[2].steps[0]', 'SCAN_THRESHOLD_BELOW_FLOOR', 'AUDIT_LEVEL too weak'),
        refusal('stages[2].steps[0]', 'SCAN_THRESHOLD_BELOW_FLOOR', 'SNYK too weak'),
        refusal('synth', 'NOT_FOUND', 'no plugin'),
      ],
    });
    expect(stepRefusalFieldErrors(err)).toEqual({
      'stages.0.steps.1.failureBehavior': 'warn is not allowed',
      'stages.2.steps.0.env': 'AUDIT_LEVEL too weak SNYK too weak',
    });
  });

  it('is null for anything else', () => {
    expect(stepRefusalFieldErrors(new ApiError('x', 400, 'VALIDATION_ERROR'))).toBeNull();
    expect(stepRefusalFieldErrors(new Error('x'))).toBeNull();
    expect(stepRefusalFieldErrors(new ApiError('x', 400, 'FAILURE_BEHAVIOR_NOT_ALLOWED', { steps: [refusal('synth', 'NOT_FOUND', 'n')] }))).toBeNull();
    expect(stepRefusalFieldErrors(null)).toBeNull();
  });
});
