// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The size bounds both disk actuators (PVC and node volume) grow under. */
export interface SteppedGrowthConfig {
  stepFactor: number;
  ceilingFactor: number;
  maxGi: number;
}

/**
 * The next size in whole GiB, or the ceiling when the disk must not grow.
 *
 * Rounds UP to a whole GiB: EBS allocates in whole GiB anyway, and a fractional
 * request would be rounded into a size this code did not choose, which would
 * then disagree with the ceiling arithmetic.
 */
export function nextStepGi(
  currentGi: number,
  originalGi: number,
  cfg: SteppedGrowthConfig,
): { toGi: number } | { atCeiling: true; ceilingGi: number } {
  const ceilingGi = Math.min(originalGi * cfg.ceilingFactor, cfg.maxGi);
  // Already at or past the ceiling: never submit, and let the caller alert.
  if (currentGi >= ceilingGi) return { atCeiling: true, ceilingGi };
  const toGi = Math.min(Math.ceil(currentGi * cfg.stepFactor), Math.floor(ceilingGi));
  // Clamping to the ceiling can land on the current size; growth must be strict
  // because neither EBS nor Kubernetes can undo an expansion.
  if (toGi <= currentGi) return { atCeiling: true, ceilingGi };
  return { toGi };
}
