// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A non-2xx answer from a peer service (internal-http). The message is
 * status-only — never the downstream body, which can carry stack traces, SQL or
 * another request's details; `code` is the peer's machine-readable `ErrorCode`
 * when it sent one (a closed enum, safe to act on) and nothing else from the body.
 *
 * Its own module so the tool layer can recognise it without loading the HTTP
 * client and its config.
 */
/**
 * The few STRUCTURED fields of a peer's error kept beside its code — each a flag
 * or a short identifier, never free text (see `errorDetailsOf`). A repository
 * refusal needs them so the create dialog can ask how to read the repository:
 * whether the org's stored GitHub token is on offer, and why a read failed.
 */
export interface DownstreamErrorDetails {
  storedToken?: { available: boolean; reason?: string };
  reason?: string;
  resetAt?: string;
  /** When the Platform model's window reopens (a 503 `PLATFORM_MODEL_SCHEDULED_OFF`), ISO. */
  resumesAt?: string;
}

export class DownstreamError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: DownstreamErrorDetails) {
    super(message);
    this.name = 'DownstreamError';
  }
}
