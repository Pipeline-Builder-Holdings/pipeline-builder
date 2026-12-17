// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The few STRUCTURED fields of a peer's error kept beside its code — each a flag
 * or a short identifier, never free text (see `errorDetailsOf`). A repository
 * refusal needs them so the card can say how the repository could be read:
 * whether the org's stored GitHub token is on offer, and why a read failed.
 */
export interface DownstreamErrorDetails {
  storedToken?: { available: boolean; reason?: string };
  reason?: string;
  resetAt?: string;
  /** When the Platform model's window reopens (a 503 `PLATFORM_MODEL_SCHEDULED_OFF`), ISO. */
  resumesAt?: string;
  /**
   * A 403's missing permission — only when the peer's refusal names one that is
   * a real api-core `Permission` (closed set; see internal-http `forbiddenDetailsOf`).
   */
  permission?: string;
  /** A 403's missing plan feature — only a real api-core `FeatureFlag`. */
  feature?: string;
  /** A 429's wait, whole seconds (`Retry-After`, else `resetAt`), bounded 1..86400. */
  retryAfterSec?: number;
}

/**
 * A non-2xx answer from a peer service (internal-http). The message is
 * status-only — never the downstream body, which can carry stack traces, SQL or
 * another request's details; `code` is the peer's machine-readable `ErrorCode`
 * when it sent one (a closed enum, safe to act on) and nothing else from the body.
 *
 * Its own module so the tool layer can recognise it without loading the HTTP
 * client and its config.
 */
export class DownstreamError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: DownstreamErrorDetails) {
    super(message);
    this.name = 'DownstreamError';
  }
}

/** Why a call got no HTTP answer at all. */
export type PeerTransportKind = 'unreachable' | 'timeout' | 'circuit_open' | 'too_large';

/**
 * A call that got NO usable HTTP answer (internal-http): connection refused, a
 * timeout, an open circuit, an oversize body. The message is the method, path
 * and kind only — never the transport's own text, which names the peer's
 * address. `kind` lets a tool say "unreachable" without parsing the message.
 */
export class PeerTransportError extends Error {
  constructor(message: string, readonly kind: PeerTransportKind) {
    super(message);
    this.name = 'PeerTransportError';
  }
}
