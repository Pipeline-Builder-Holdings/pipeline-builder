// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ErrorCode } from '@pipeline-builder/api-core';
import { serverConfig } from '@/lib/config';

/** Relative in the browser (requests go through the gateway), the absolute gateway origin for SSR. */
export const API_URL = typeof window !== 'undefined' ? '' : serverConfig.platformBaseUrl;

/** Build a query string from optional params, filtering out undefined/null/empty values. */
export function buildQuery(params?: Record<string, unknown>): string {
  if (!params) return '';
  const entries = Object.entries(params)
    // `v != null` drops both undefined AND null (String(null) → the literal
    // "null", which would otherwise be sent as ?foo=null when a filter clears).
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => [k, String(v)]);
  return entries.length ? '?' + new URLSearchParams(entries).toString() : '';
}

/**
 * Seconds a `Retry-After` (or `RateLimit-Reset`) value says to wait, or
 * `undefined` when it says nothing usable. The header is either a delay in
 * seconds or an HTTP date; a past date or a non-positive delay is "nothing".
 * Unclamped: a caller with its own bound applies it.
 */
export function parseRetryAfterSeconds(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const seconds = /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : (Date.parse(trimmed) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : undefined;
}

/**
 * Decode a base64url segment (a JWT's header or claims) to text. The bytes are
 * UTF-8 — the token carries the username, email and organization name — so
 * `atob`'s one-char-per-byte string is decoded, not returned as is (which
 * turned "Société" into "SociÃ©tÃ©"). A malformed sequence throws, like a
 * malformed segment.
 */
export function base64UrlDecode(str: string): string {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  // Percent-escape each byte and let decodeURIComponent read them as UTF-8
  // (no TextDecoder: it is missing from the jsdom build the suites run under).
  return decodeURIComponent(Array.from(atob(base64), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''));
}

/**
 * The parsed claims segment of a JWT. Throws when the token has no payload
 * segment or it is not base64url JSON — callers decode inside a `try`.
 */
export function decodeTokenClaims(token: string): Record<string, unknown> {
  const segment = token.split('.')[1];
  if (segment === undefined) throw new Error('token has no payload segment');
  return JSON.parse(base64UrlDecode(segment));
}

/**
 * The backend error codes the client answers with something other than "show
 * the error". Type-checked against api-core's `ErrorCode`, which a client
 * bundle may not import at runtime.
 */
const ACCESS_TOKEN_REFUSAL_CODES = ['TOKEN_EXPIRED', 'TOKEN_INVALID', 'TOKEN_MISSING', 'TOKEN_REVOKED'] as const satisfies readonly `${ErrorCode}`[];
const STEP_UP_ERROR_CODES = [
  'STEP_UP_REQUIRED', 'STEP_UP_INVALID', 'STEP_UP_MISMATCH', 'STEP_UP_REPLAY',
  // The confirmation was real but earned by the wrong factor: the route
  // demands a passkey or an authenticator code. Same handling — re-prompt —
  // with the modal restricted to those two.
  'STEP_UP_METHOD_REQUIRED',
] as const satisfies readonly `${ErrorCode}`[];
const MFA_ERROR_CODES = ['MFA_REQUIRED', 'REAUTH_REQUIRED'] as const satisfies readonly `${ErrorCode}`[];

function isOneOf(codes: readonly string[], code: string | undefined): boolean {
  return code !== undefined && codes.includes(code);
}

/**
 * True iff a 401 says the ACCESS TOKEN itself is no good — expired, invalid,
 * missing or revoked (api-core `requireAuth` and platform's auth middleware
 * answer with exactly these codes). Only such a 401 is worth a token refresh
 * and a retry. Every other 401 is a verdict on what the request carried — a
 * wrong authenticator code, password or passkey (`TOTP_INVALID_CODE`,
 * `INVALID_CREDENTIALS`), a step-up or MFA refusal — and re-sending it after a
 * refresh would only submit the same refused credential a second time (and
 * count it twice toward the lockout).
 */
export function isAccessTokenRefusal(code?: string): boolean {
  return isOneOf(ACCESS_TOKEN_REFUSAL_CODES, code);
}

/** True iff the backend error code indicates the request needs a fresh step-up. */
export function isStepUpErrorCode(code?: string): boolean {
  return isOneOf(STEP_UP_ERROR_CODES, code);
}

/**
 * True iff the backend refused because the SESSION is not strong enough,
 * rather than because it is invalid.
 *
 * These 401s must NOT be treated like an expired token: refreshing can never
 * raise a session's assurance level or reset its sign-in time, so a refresh
 * would burn a round trip and then fail again. The answer is to send the person
 * to enrolment (`MFA_REQUIRED`) or to a fresh sign-in (`REAUTH_REQUIRED`) — and
 * never to sign them out, which would lose the very session they need in order
 * to enrol.
 */
export function isMfaErrorCode(code?: string): boolean {
  return isOneOf(MFA_ERROR_CODES, code);
}

/**
 * The one extra thing a write an Ask proposal can commit accepts, beyond its
 * own body.
 *
 * Design rule 6: a change an AI drafted and an admin clicked Apply on must be
 * distinguishable in the hash-chained audit trail from a change the admin made
 * themselves. It travels as a pair of HEADERS rather than a body field so it
 * cannot collide with a domain field, cannot be persisted as one, and never
 * reaches the route's Zod schema at all — see `ASK_PROPOSED_BY_HEADER` and
 * `ASK_PROPOSAL_TOKEN_HEADER` in `@pipeline-builder/api-core/ask-proposals`.
 *
 * The one field is the signed proposal token ask-agent issued with the draft:
 * the proposer header is sent exactly when a token is, so no caller can claim an
 * Ask draft without the server-verifiable proof that it is one.
 *
 * Only the Ask panel's confirm path sets it (`proposal-commit.ts`); every other
 * caller omits it and its write records no proposer, which is the distinction.
 */
export interface ProposedByOptions {
  /** The draft's signed proposal token (the `proposal` event's `proposalToken`). */
  proposalToken: string;
}
