// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared plumbing for the agent's read + propose tools:
 *  - unwrap the services' `{ data: … }` envelope and page a list route;
 *  - word a peer's refusal of a delegated generation ({@link peerRefusal}) —
 *    from its status and ErrorCode, never its body;
 *  - report a failed read as a structured {@link Unavailable} ({@link settleRead},
 *    rule R2);
 *  - SHAPE a downstream read into the few facts the model needs: an allowlist
 *    ({@link pickFields}, R3) and someone else's text masked and capped
 *    ({@link asUntrusted}, R6) — anything in the model's context can surface in
 *    its prose, so addresses, webhook URLs and raw error bodies must never get there;
 *  - turn a model-supplied `changes` object plus the entity's CURRENT state into
 *    the `{ changedFields, current, proposed, changedPaths, refusedFields }`
 *    diff every change proposal carries: allowlisted fields only, the reviewed
 *    diff as the commit payload, and off-allowlist fields reported, not dropped.
 */

import { platformModelWindow } from '@pipeline-builder/ai-core';
import { ErrorCode } from '@pipeline-builder/api-core';
import { z } from 'zod';

import { DownstreamError, PeerTransportError } from './downstream-error.js';
import { maskedText } from './secret-redaction.js';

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
  + 'Ask again with a smaller or more specific request.';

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
    + 'If it\'s private, add an access token under Repository access → Private repository token in the Ask panel and ask again, '
    + 'or use Create pipeline → Git URL, which can also read it with your organization\'s stored GitHub token.',
  [ErrorCode.REPOSITORY_MOVED]: 'The repository was renamed or moved. Ask again with its current URL.',
  [ErrorCode.VALIDATION_ERROR]: 'The repository URL wasn\'t accepted, or the repository couldn\'t be analyzed. '
    + 'Give the repository\'s https://, ssh:// or git@ URL, without credentials.',
} as const satisfies Partial<Record<ErrorCode, string>>;

/** A peer's 409 `AI_PROVIDER_REQUIRED`: there is no Platform model to draft on (the only model Ask uses). */
const PROVIDER_REQUIRED = 'No draft was generated: the platform model is not available right now. The help topics cover the same material.';

/**
 * A peer's 503 `PLATFORM_MODEL_SCHEDULED_OFF`: the window closed mid-turn. The
 * sentence (which names the window and when it is back) is this service's own
 * reading of the same schedule the peer enforces — never the peer's body.
 */
function platformModelOffRefusal(): string {
  const window = platformModelWindow();
  const off = window.state === 'closed' && window.message ? `${window.message}.` : 'The platform model is off right now.';
  return `${off} No draft was generated — ask again then.`;
}

/**
 * A from-repository tool's peer answered 429 `REPOSITORY_RATE_LIMITED`: the Git
 * host's limit on anonymous reads is used up (GitHub allows 60 an hour). A token
 * lifts it, so say where to add one.
 */
const REPOSITORY_READ_RATE_LIMITED = 'The Git host\'s limit on anonymous reads is used up for now. '
  + 'Try again later — or add an access token under Repository access → Private repository token in the Ask panel, which raises the limit.';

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
 * Why a read gave nothing (rule R2), keyed, with our one-line wording (what the
 * model relays when it has nothing better). A closed set, so the model (and the
 * `ask_tool_calls_total{kind}` label) can act on it:
 *  - `forbidden`: the caller lacks a permission (`permission` names it when the
 *    peer did);
 *  - `signed_out`: the peer rejected the caller's session (a 401: the token
 *    expired or was revoked during the turn) — not a missing permission;
 *  - `plan`: the org's plan lacks a feature (`feature` names it when known);
 *  - `disabled`: the instance or org switched the capability off;
 *  - `not_found`: no such entity, gone (410), or not visible to this org;
 *  - `rate_limited`: refused for now — `retryAfterSec` when the peer said;
 *  - `unreachable`: the peer could not be reached or is down (connect, timeout, 502-504);
 *  - `error`: anything else.
 */
const UNAVAILABLE_MESSAGES = {
  forbidden: 'You do not have permission to read this.',
  signed_out: 'Your session could not be verified by this service; sign in again.',
  plan: 'Your organization\'s plan does not include this.',
  disabled: 'This is switched off on this instance or for your organization.',
  not_found: 'Not found, or not visible to your organization.',
  rate_limited: 'Refused for now by a rate limit or quota. Try again later.',
  unreachable: 'The service that holds this could not be reached right now.',
  error: 'The read failed.',
} as const satisfies Record<string, string>;

export type UnavailableKind = keyof typeof UNAVAILABLE_MESSAGES;

/** Our one-line wording for an {@link UnavailableKind}. */
export function unavailableMessage(kind: UnavailableKind): string {
  return UNAVAILABLE_MESSAGES[kind];
}

/** True for an {@link UnavailableKind} (own keys only). */
export function isUnavailableKind(kind: string): kind is UnavailableKind {
  return Object.hasOwn(UNAVAILABLE_MESSAGES, kind);
}

/** A structured read failure. `message` is OUR fixed wording — never a peer's text. */
export interface Unavailable { kind: UnavailableKind; permission?: string; feature?: string; retryAfterSec?: number; message?: string }

/**
 * The ErrorCodes whose kind holds whatever the status: the plan lacks it, or
 * the capability is switched off (instance, org or schedule). Only a code a
 * peer sends on a code-bearing status (internal-http) can arrive here.
 */
const KIND_BY_CODE = {
  [ErrorCode.VERIFIED_PLAN_REQUIRED]: 'plan',
  [ErrorCode.AI_DISABLED]: 'disabled',
  [ErrorCode.ASK_DISABLED]: 'disabled',
  [ErrorCode.ASK_SCHEDULED_OFF]: 'disabled',
  [ErrorCode.BILLING_DISABLED]: 'disabled',
  [ErrorCode.ORG_AI_DISABLED_BY_PARENT]: 'disabled',
  [ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF]: 'disabled',
  [ErrorCode.PLUGIN_PUBLISHING_DISABLED]: 'disabled',
  [ErrorCode.PLUGIN_REVIEWS_DISABLED]: 'disabled',
  [ErrorCode.PLUGIN_REMEDIATION_DISABLED]: 'disabled',
  [ErrorCode.PLUGIN_REMEDIATION_MODE_OFF]: 'disabled',
  [ErrorCode.PIPELINE_REMEDIATION_OFF]: 'disabled',
} as const satisfies Partial<Record<ErrorCode, UnavailableKind>>;

/** The kind of an uncoded refusal, by status. */
const KIND_BY_STATUS: Readonly<Record<string, UnavailableKind>> = {
  401: 'signed_out',
  403: 'forbidden',
  404: 'not_found',
  410: 'not_found',
  429: 'rate_limited',
  502: 'unreachable',
  503: 'unreachable',
  504: 'unreachable',
};

/** Node's socket error codes for a peer that could not be reached. */
const UNREACHABLE_SOCKET_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);

/** The structured {@link Unavailable} for a failed read. Reads only status, code and allowlisted details. */
export function unavailableOf(err: unknown): Unavailable {
  const of = (kind: UnavailableKind, extra: Omit<Unavailable, 'kind' | 'message'> = {}): Unavailable => ({ kind, ...extra, message: unavailableMessage(kind) });
  if (err instanceof DownstreamError) {
    const d = err.details ?? {};
    // A plan refusal names its feature: the shared `requireFeature` gate answers
    // 403 INSUFFICIENT_PERMISSIONS with `details.feature`.
    const kind = byCode<UnavailableKind>(KIND_BY_CODE, err.code)
      ?? (err.status === 403 && d.feature ? 'plan' : undefined)
      ?? byCode(KIND_BY_STATUS, String(err.status))
      ?? 'error';
    if (kind === 'plan') return of('plan', d.feature ? { feature: d.feature } : {});
    if (kind === 'forbidden') return of('forbidden', d.permission ? { permission: d.permission } : {});
    if (kind === 'rate_limited') return of('rate_limited', d.retryAfterSec !== undefined ? { retryAfterSec: d.retryAfterSec } : {});
    return of(kind);
  }
  if (err instanceof PeerTransportError) return of(err.kind === 'too_large' ? 'error' : 'unreachable');
  const e = err as { name?: unknown; code?: unknown } | null;
  if (e && typeof e === 'object') {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return of('unreachable');
    if (typeof e.code === 'string' && UNREACHABLE_SOCKET_CODES.has(e.code)) return of('unreachable');
  }
  return of('error');
}

/**
 * Run a downstream read the caller may legitimately be refused (a member
 * without `plugins:write` cannot see the build queue) and report the outcome
 * instead of failing the whole tool: a failure is a STRUCTURED {@link Unavailable}
 * (rule R2) derived from the peer's HTTP status + api-core ErrorCode — never the
 * error's text, which can name a peer's address or path. Never throws, never
 * retries (a 429 is reported with its wait, not sat through).
 */
export async function settleRead<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; unavailable: Unavailable }> {
  try {
    return { ok: true, value: await read() };
  } catch (err) {
    return { ok: false, unavailable: unavailableOf(err) };
  }
}

/**
 * Text SOMEONE ELSE wrote (a plugin author's description, a rule's message, a
 * request note, an audit detail) as the model may see it (rule R6): masked with
 * the shared secret patterns FIRST (so a cut cannot leave a matchable prefix),
 * then capped at `cap` characters with a `[CUT: n more characters]` marker.
 * Non-strings are serialised; null/undefined → null.
 */
export function asUntrusted(text: unknown, cap: number): string | null {
  return maskedText(text, cap, (more) => ` [CUT: ${more} more characters]`);
}

/**
 * The allowlist shaper (rule R3): only `fields` are copied, a missing one is
 * omitted, and a non-record is `{}`. A record is NEVER passed through, so a new
 * column on the peer (`sourceKey`, `readmeHtml`) cannot reach the model.
 */
export function pickFields(record: unknown, fields: readonly string[]): Record<string, unknown> {
  const src = asRecord(record);
  const out: Record<string, unknown> = {};
  for (const f of fields) if (Object.hasOwn(src, f) && src[f] !== undefined) out[f] = src[f];
  return out;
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

/**
 * An entity's `updatedAt` as the ISO string the update routes compare (at
 * millisecond precision): the optimistic-concurrency token of an edit's base
 * read. Null when the read carried no usable timestamp.
 */
export function isoTimestampOf(value: unknown): string | null {
  const d = typeof value === 'string' ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}
