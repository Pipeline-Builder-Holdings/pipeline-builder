// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { SourceOptionsUnavailableReason } from '@pipeline-builder/api-core/pipeline-runners';

/**
 * Whether the org's stored GitHub token can read the repository — the
 * REPOSITORY_NOT_ACCESSIBLE / REPOSITORY_RATE_LIMITED answer's
 * `details.storedToken` (github.com only): a pipeline runner can read with it,
 * or why none can.
 */
export interface StoredTokenChoice {
  available: boolean;
  reason?: string;
}

/**
 * Why the stored GitHub token can't read the repository (the server's
 * `details.storedToken.reason`). `runner_choice_required` keeps the choice.
 */
const STORED_TOKEN_UNAVAILABLE_COPY = {
  no_runner: 'No account connector can read with the stored GitHub token yet.',
  runner_unreachable: "The account connector that reads with the stored GitHub token can't be reached right now.",
  team_deploys_not_shared: "The account connector that holds the stored GitHub token isn't shared with your team.",
  rate_limited: 'Too many connector lookups right now — paste a token, or try again in a minute.',
  token_missing: 'No GitHub token is stored for your organization yet.',
} as const satisfies Record<Exclude<SourceOptionsUnavailableReason, 'runner_choice_required'> | 'token_missing', string>;

/** Whether the stored token is a choice: a runner can read with it, or several can and one must be named. */
export function storedTokenOffered(choice: StoredTokenChoice | null | undefined): boolean {
  return !!choice && (choice.available || choice.reason === 'runner_choice_required');
}

/** Why the stored token is not a choice, or null when it is one, or the server named no known reason. */
export function storedTokenUnavailable(choice: StoredTokenChoice | null | undefined): string | null {
  const reason = choice && !storedTokenOffered(choice) ? choice.reason : undefined;
  return reason !== undefined && Object.hasOwn(STORED_TOKEN_UNAVAILABLE_COPY, reason)
    ? STORED_TOKEN_UNAVAILABLE_COPY[reason as keyof typeof STORED_TOKEN_UNAVAILABLE_COPY]
    : null;
}
