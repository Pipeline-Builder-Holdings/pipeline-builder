// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared plumbing for the agent's read + propose tools.
 *
 * Three jobs:
 *  - unwrap the services' `{ data: … }` envelope,
 *  - SHAPE a downstream read into the few facts the model needs (anything in
 *    the model's context can surface in its prose, so addresses, webhook URLs
 *    and raw error bodies must never get there),
 *  - turn a model-supplied `changes` object plus the entity's CURRENT state into
 *    the `{ changedFields, current, proposed, changedPaths, refusedFields }`
 *    diff every change proposal carries: allowlisted fields only, the reviewed
 *    diff as the commit payload, and off-allowlist fields reported, not dropped.
 */

import { platformModelWindow } from '@pipeline-builder/ai-core';
import { ErrorCode } from '@pipeline-builder/api-core';
import { z } from 'zod';

import { DownstreamError } from './downstream-error.js';

/** Unwrap `sendSuccess`'s `{ data: … }` envelope; tolerate a bare body. */
export function unwrap<T>(res: unknown): T | undefined {
  if (res && typeof res === 'object' && 'data' in res) {
    return (res as { data?: T }).data;
  }
  return res as T | undefined;
}

/**
 * What a generating tool tells the model when a quota refused its generation.
 * One wording for both paths: an in-process draft whose own reservation was
 * denied, and a delegated generator that answered 429 — so the model (and the
 * user reading its reply) hears the same thing whichever path ran. Keyed by the
 * peer's ErrorCode where it sent one.
 */
export const AI_QUOTA_EXHAUSTED = 'The organization has no AI generation quota left for this period.';

/**
 * The specific refusals a peer can name (its 429 `code`), each with the wording
 * the model relays. Any other code — `QUOTA_EXCEEDED`, an unknown one, none —
 * is the period cap ({@link AI_QUOTA_EXHAUSTED}).
 */
const QUOTA_REFUSAL_MESSAGES = {
  [ErrorCode.AI_MEMBER_SHARE_EXCEEDED]: 'You have used your share of the organization\'s AI generation quota for this period.',
  [ErrorCode.AI_TOKEN_BUDGET_EXCEEDED]: 'The organization\'s AI token budget for this period is used up.',
  [ErrorCode.RATE_LIMIT_EXCEEDED]: 'The generator is rate-limited right now. Try again in a minute.',
} as const satisfies Partial<Record<ErrorCode, string>>;

/**
 * `table[code]` for a code the table itself names, else undefined. Own keys
 * only, so a peer's code like `constructor` can never read the prototype.
 */
function byCode<T>(table: Readonly<Partial<Record<string, T>>>, code: string | undefined): T | undefined {
  return code !== undefined && Object.hasOwn(table, code) ? table[code] : undefined;
}

export function quotaRefusalMessage(code: string | undefined): string {
  return byCode<string>(QUOTA_REFUSAL_MESSAGES, code) ?? AI_QUOTA_EXHAUSTED;
}

/**
 * A delegated generator answered 502 `AI_OUTPUT_INVALID`: the model replied, but
 * not with a usable draft. Our wording — only the peer's CODE is read, never its
 * body (see internal-http).
 */
const AI_OUTPUT_UNUSABLE = 'The AI model\'s answer was not a usable draft: it was cut off, was not valid JSON, or did not match the required format. '
  + 'Choose a larger or more capable model and try again.';

/**
 * What a from-repository tool says when its peer refused the REPOSITORY (a 400),
 * keyed by the peer's ErrorCode. Our wording — only the code is read.
 *  - REPOSITORY_NOT_ACCESSIBLE: private (no token could read it) or missing;
 *    says how to give it access — the Ask panel's own token field, or the create
 *    dialog, which can also read it with the org's stored GitHub token.
 *  - REPOSITORY_MOVED: the repository was renamed or moved; its current URL is needed.
 *  - VALIDATION_ERROR: the URL itself was refused (credentials in it, not a
 *    repository URL) or the repository couldn't be analyzed.
 */
const REPOSITORY_REFUSAL_MESSAGES = {
  [ErrorCode.REPOSITORY_NOT_ACCESSIBLE]: 'The repository is private or doesn\'t exist, so it couldn\'t be read. '
    + 'If it\'s private, add an access token under Private repository token in the Ask panel\'s model settings and ask again, '
    + 'or use Create pipeline → Git URL, which can also read it with your organization\'s stored GitHub token.',
  [ErrorCode.REPOSITORY_MOVED]: 'The repository was renamed or moved. Ask again with its current URL.',
  [ErrorCode.VALIDATION_ERROR]: 'The repository URL wasn\'t accepted, or the repository couldn\'t be analyzed. '
    + 'Give the repository\'s https://, ssh:// or git@ URL, without credentials.',
} as const satisfies Partial<Record<ErrorCode, string>>;

/** A peer's 409 `AI_PROVIDER_REQUIRED`: there is no Platform model to draft on. */
const PROVIDER_REQUIRED = 'No draft was generated: the platform model is not available right now — choose an AI provider and key in the Ask panel\'s model settings, then ask again.';

/**
 * A peer's 503 `PLATFORM_MODEL_SCHEDULED_OFF`: the window closed mid-turn. The
 * sentence (which names the window and when it is back) is this service's own
 * reading of the same schedule the peer enforces — never the peer's body.
 */
function platformModelOffRefusal(): string {
  const window = platformModelWindow();
  const off = window.state === 'closed' && window.message ? `${window.message}.` : 'The platform model is off right now.';
  return `${off} No draft was generated — ask again then, or choose an AI provider and key in the Ask panel's model settings.`;
}

/**
 * A from-repository tool's peer answered 429 `REPOSITORY_RATE_LIMITED`: the Git
 * host's limit on anonymous reads is used up (GitHub allows 60 an hour). A token
 * lifts it, so say where to add one.
 */
const REPOSITORY_READ_RATE_LIMITED = 'The Git host\'s limit on anonymous reads is used up for now. '
  + 'Try again later — or add an access token under Private repository token in the Ask panel\'s model settings, which raises the limit.';

/** The refusals that read the same on every delegated call: the peer's status and code, and what the model is told. */
const FIXED_REFUSALS: Readonly<Partial<Record<ErrorCode, { status: number; message: () => string }>>> = {
  [ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF]: { status: 503, message: platformModelOffRefusal },
  [ErrorCode.AI_PROVIDER_REQUIRED]: { status: 409, message: () => PROVIDER_REQUIRED },
  [ErrorCode.AI_OUTPUT_INVALID]: { status: 502, message: () => AI_OUTPUT_UNUSABLE },
};

/**
 * What a generating tool tells the user when its peer refused it, or null when
 * the failure isn't one a user can act on (the caller rethrows). One mapping for
 * every delegated call — a generation and the from-repository analysis — so the
 * same refusal reads the same wherever it surfaced. Only the peer's CODE is read,
 * never its body (see internal-http).
 *  - 429: the quota / rate-limit wording ({@link quotaRefusalMessage}); for a
 *    `repository` call a REPOSITORY_RATE_LIMITED is the Git host's limit
 *    ({@link REPOSITORY_READ_RATE_LIMITED}).
 *  - 502 AI_OUTPUT_INVALID: the model's answer was unusable ({@link AI_OUTPUT_UNUSABLE}).
 *  - 503 PLATFORM_MODEL_SCHEDULED_OFF: the Platform model's window closed while
 *    the turn ran (a turn crossing the close) — {@link platformModelOffRefusal},
 *    which says when it is back.
 *  - 409 AI_PROVIDER_REQUIRED: the peer has no Platform model to run the draft on
 *    ({@link PROVIDER_REQUIRED}).
 *  - 400, `repository` calls only: {@link REPOSITORY_REFUSAL_MESSAGES}.
 */
export function peerRefusal(err: unknown, opts: { repository?: boolean } = {}): string | null {
  if (!(err instanceof DownstreamError)) return null;
  const fixed = byCode(FIXED_REFUSALS, err.code);
  if (fixed && fixed.status === err.status) return fixed.message();
  if (err.status === 429) {
    return opts.repository && err.code === ErrorCode.REPOSITORY_RATE_LIMITED ? REPOSITORY_READ_RATE_LIMITED : quotaRefusalMessage(err.code);
  }
  if (opts.repository && err.status === 400) return byCode<string>(REPOSITORY_REFUSAL_MESSAGES, err.code) ?? null;
  return null;
}

/** How many validation issues a decline names — enough to fix the draft, not a dump. */
const MAX_SCHEMA_ISSUES = 5;

/**
 * A target route's validator verdict on a draft, in one line: `path: message`
 * per issue (`inputs.0.type: Invalid option …`). The messages are the shared
 * api-core schemas' own — the exact 400 the route would answer — never a peer's
 * response body.
 */
export function schemaProblems(error: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> }): string {
  const shown = error.issues.slice(0, MAX_SCHEMA_ISSUES).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`);
  const more = error.issues.length - shown.length;
  return shown.join('; ') + (more > 0 ? `; and ${more} more` : '');
}

/** A plain object, or `{}` — never an array. */
export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** An array, or `[]`. */
export function asArray<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

/**
 * Run a downstream read that the caller may legitimately lack permission for
 * (a member without `plugins:write` cannot see the build queue) and report the
 * outcome instead of failing the whole tool. The reason is the client's own
 * status-only message — never a downstream body.
 */
export async function settle<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
  try {
    return { ok: true, value: await read() };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'unavailable' };
  }
}

/** Structural equality for JSON-ish values (order-sensitive for arrays). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

/** Stable key order so two structurally equal objects serialize identically. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const src = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(src).sort().map((k) => [k, sortKeys(src[k])]));
  }
  return v;
}

/** Cap on how many leaf paths a diff reports — a card renders a list, not a dump. */
const MAX_CHANGED_PATHS = 200;

/**
 * Dotted leaf paths that differ between two values. Used only for DISPLAY — the
 * commit payload is keyed by the top-level `changedFields`, never by these.
 */
export function changedPaths(current: unknown, proposed: unknown, prefix = ''): string[] {
  const out: string[] = [];
  walk(current, proposed, prefix, out);
  return out.slice(0, MAX_CHANGED_PATHS);
}

function walk(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length >= MAX_CHANGED_PATHS) return;
  if (sameValue(a, b)) return;
  const bothObjects = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b);
  if (!bothObjects) {
    out.push(path || '(root)');
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) walk(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    walk(left[key], right[key], path ? `${path}.${key}` : key, out);
  }
}

/** The diff half of a change proposal. */
export interface FieldDiff {
  changedFields: string[];
  current: Record<string, unknown>;
  proposed: Record<string, unknown>;
  changedPaths: string[];
  refusedFields: string[];
}

/**
 * Build the diff a change proposal carries.
 *
 * `allowed` is the tool's ALLOWLIST: a key outside it is refused
 * and counted, never applied — a new settable field stays unavailable to the
 * agent until somebody deliberately adds it. A key whose proposed value already
 * equals the current one is dropped: the card must show only real changes, so
 * "no-op padding" cannot pad a diff a reviewer then skims past.
 */
export function buildDiff(
  currentDoc: Record<string, unknown>,
  changes: Record<string, unknown>,
  allowed: readonly string[],
): FieldDiff {
  const allow = new Set(allowed);
  const changedFields: string[] = [];
  const current: Record<string, unknown> = {};
  const proposed: Record<string, unknown> = {};
  const paths: string[] = [];
  const refusedFields: string[] = [];

  for (const key of Object.keys(changes)) {
    if (!allow.has(key)) {
      refusedFields.push(key);
      continue;
    }
    const before = currentDoc[key];
    const after = changes[key];
    if (sameValue(before, after)) continue;
    changedFields.push(key);
    current[key] = before ?? null;
    proposed[key] = after;
    paths.push(...changedPaths(before, after, key));
  }

  return { changedFields, current, proposed, changedPaths: paths.slice(0, MAX_CHANGED_PATHS), refusedFields };
}

/** The most rows a catalog read (`list_pipelines`, `list_templates`) puts in front of the model. */
export const CATALOG_PAGE = 20;
/** The most characters of a catalog entry's free-text description the model is shown. */
export const CATALOG_DESCRIPTION_CHARS = 200;

/**
 * A model-supplied catalog-list filter (`list_pipelines`, `list_templates`):
 * optional, trimmed, and bounded so a runaway value is refused at the tool call.
 */
export const ListFilter = z.string().trim().min(1).max(128).optional();

/**
 * The `&key=value` suffix for the filters that are set, each value URL-encoded
 * (a keyword with `&` must not become a second parameter).
 */
export function listQuery(filters: Record<string, string | undefined>): string {
  return Object.entries(filters)
    .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0)
    .map(([k, v]) => `&${k}=${encodeURIComponent(v)}`)
    .join('');
}

/**
 * One page of a paginated list route (`{ <key>: [...], pagination: { hasMore } }`),
 * tolerating a bare array. `hasMore` says the catalog has more than the model saw.
 */
export function listPage(res: unknown, key: string): { rows: Record<string, unknown>[]; hasMore: boolean } {
  const body = unwrap<unknown>(res);
  if (Array.isArray(body)) return { rows: body.map(asRecord), hasMore: false };
  const rec = asRecord(body);
  return { rows: asArray(rec[key]).map(asRecord), hasMore: asRecord(rec.pagination).hasMore === true };
}
