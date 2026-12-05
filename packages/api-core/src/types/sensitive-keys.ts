// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The sensitive-KEY denylist: which object keys have their value masked
 * wholesale. Dependency-free so the browser imports it through the
 * `@pipeline-builder/api-core/sensitive-keys` subpath (the audit UI's
 * `redactDetails`) instead of keeping a hand-synced copy; the value patterns
 * and the masking layers built on it live in `utils/sensitive-patterns.ts`.
 */

/**
 * Keys whose VALUE must be masked wholesale, regardless of the value's shape.
 * Case-insensitive.
 *
 * Two kinds of term:
 *  - ANYWHERE in the key: password, secret, bearer, authorization, cookie
 *    (`set-cookie` included), api key, private key, Stripe key/secret, Mongo URI;
 *  - as the WHOLE key or its SUFFIX: token, prompt, body, headers, credentials —
 *    so `refreshToken` / `access_token` / `systemPrompt` / `requestBody` are
 *    masked while `inputTokens` (a count), `tokenCount`, `promptLength` and
 *    `bodySize` stay readable.
 *
 * The stored log line is the service's whole JSON record, so this list is what
 * keeps secrets out of Loki; `SENSITIVE_JSON_KEY_SOURCE` (utils/sensitive-patterns.ts)
 * is the same list as an RE2 fragment for the ingest backstop.
 */
/** Key terms that mark a key sensitive ANYWHERE in it (`dbPassword`, `x-api-key`). */
export const SENSITIVE_KEY_TERMS_ANYWHERE = [
  'password', 'passwd', 'secret', 'bearer', 'authorization', 'cookie', 'api[_-]?key', 'private[_-]?key',
  'stripe[_-]?(?:key|secret)', 'mongo(?:db)?[_-]?uri',
] as const;
/** Key terms that mark a key sensitive only as its whole key or SUFFIX. */
export const SENSITIVE_KEY_TERMS_SUFFIX = ['token', 'prompt', 'body', 'headers', 'credentials?'] as const;

export const SENSITIVE_KEY_PATTERN = new RegExp(
  `${SENSITIVE_KEY_TERMS_ANYWHERE.join('|')}|^auth(?:_header)?$|(?:${SENSITIVE_KEY_TERMS_SUFFIX.join('|')})$`,
  'i',
);
