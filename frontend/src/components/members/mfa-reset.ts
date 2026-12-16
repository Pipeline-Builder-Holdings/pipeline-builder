// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The MFA reset forms' limits, shared by the two-person and the direct reset. */

/** Shortest reason the server accepts — enough to say what happened. */
export const MIN_RESET_REASON = 10;
/** Longest reason the reset forms take. */
export const MAX_RESET_REASON = 500;
/** The enrolment grace an approved reset grants (platform's default, which these forms never override). */
export const MFA_RESET_GRACE_HOURS = 72;
