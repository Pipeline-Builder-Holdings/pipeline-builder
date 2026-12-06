// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Defense-in-depth redaction for free-form audit `details` blobs.
 *
 * The audit UI renders and exports the emitter-controlled `details` object
 * verbatim. If any emitter ever puts a secret / token / AWS account id into
 * it, an admin would see and export it. This helper produces a redacted DEEP
 * COPY of a details object so both render and export paths stay clean.
 *
 * Two independent passes:
 *   1. Sensitive-key masking — any key whose name matches a sensitive pattern
 *      has its value replaced wholesale (regardless of the value's shape).
 *   2. AWS-account-id scrubbing — any 12-digit run in a string value (incl.
 *      the account segment of an ARN) is replaced, since an AWS account id
 *      must never appear or persist.
 *
 * This is a client-side belt-and-suspenders layer; emitters should still
 * avoid putting secrets in `details` server-side.
 */

import { SENSITIVE_KEY_PATTERN as SERVER_SENSITIVE_KEY_PATTERN } from '@pipeline-builder/api-core/sensitive-keys';

const REDACTED = '[REDACTED]';

/**
 * Keys whose values must be masked: the services' own key denylist
 * (`@pipeline-builder/api-core/sensitive-keys`, the one the loggers use),
 * widened for this client-side layer with `token` ANYWHERE in the key (the
 * server only masks it as a suffix, so a count like `inputTokens` stays
 * readable in logs) and `account` / `accountId`, so AWS-account-bearing keys
 * are masked by name as well as by value shape. Case-insensitive.
 */
const SENSITIVE_KEY_PATTERN = new RegExp(`${SERVER_SENSITIVE_KEY_PATTERN.source}|token|account`, 'i');

/**
 * Matches a run of exactly 12 digits that is NOT part of a longer digit run.
 * Bounded by non-digits (or string edges) so the account segment of an ARN
 * — `arn:aws:kms:us-east-1:123456789012:key/x` — is caught while a longer
 * numeric id is left alone.
 */
const AWS_ACCOUNT_ID = /(?<!\d)\d{12}(?!\d)/g;

/**
 * Scrub AWS-account-id-shaped tokens out of a single string (incl. the
 * account segment of an ARN). Exported so render surfaces that show
 * free-form strings — KMS key ARNs, Loki log lines/fields, registry image
 * `Env`/history entries, JWT claim values — can defensively redact a value
 * before it reaches the DOM or the clipboard, mirroring what `redactDetails`
 * does for structured `details` blobs.
 */
export function redactString(s: string): string {
  return s.replace(AWS_ACCOUNT_ID, REDACTED);
}

function redactValue(value: unknown, depth: number): unknown {
  // Cap depth so a pathological / deeply-nested blob can't lock the render —
  // but fail CLOSED: returning the subtree as-is would show and export
  // anything nested past the cap in the clear, sensitive keys and account ids
  // included — the one part of the blob this function had not inspected.
  if (depth > 8) return REDACTED;
  if (typeof value === 'string') return redactString(value);
  // A 12-digit account id stored as a NUMBER (`{ owner: 123456789012 }`) is
  // the same leak as the string form.
  if (typeof value === 'number') return redactString(String(value)) === String(value) ? value : REDACTED;
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_PATTERN.test(k) ? REDACTED : redactValue(v, depth + 1);
  }
  return out;
}

/**
 * Return a redacted deep copy of an audit `details` object. Never mutates
 * the input. Safe to call with `undefined` (returns `undefined`).
 */
export function redactDetails<T>(details: T): T {
  if (details == null) return details;
  return redactValue(details, 0) as T;
}
