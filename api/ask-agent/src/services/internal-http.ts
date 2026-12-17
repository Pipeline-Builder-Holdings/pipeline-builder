// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// Token-forwarding client for the agent's read/propose tools. The "Ask" agent acts
// STRICTLY on behalf of the calling user by forwarding their bearer token to the
// existing service routes, so compliance, quota, permissions, and tenancy apply
// exactly as they do for the user's own requests. Exactly ONE call leaves on
// ask-agent's own service identity instead — `readInstanceEmailStatus` at the bottom,
// which reads a single instance-wide boolean that carries no tenant data at all;
// every other call in this file is the caller's, and a new one must stay so.
//
// Every forwarded call also carries ask-agent's signed ON-BEHALF marker (api-core
// `onBehalfHeaders`, bound to the caller and org): the agent turn was already
// metered (and AI-reserved) when it arrived here, so the peer's apiCalls meter
// and check skip the hop instead of billing the user 10-20 calls per turn. It
// waives the call budget only — the peer's tenancy, permission and reservation
// gates (a delegated `/generate` still reserves its own aiCalls slot) apply.
// Base URLs come from the typed `server.services` config (PIPELINE_SERVICE_HOST/PORT,
// PLUGIN_SERVICE_HOST/PORT, PLATFORM_SERVICE_HOST/PORT, COMPLIANCE_SERVICE_HOST/PORT,
// REPORTING_SERVICE_HOST/PORT, QUOTA_SERVICE_HOST/PORT, BILLING_SERVICE_HOST/PORT) — the same discovery config
// every other service uses — and, for ops-center (which that typed config does
// not carry), api-core's `serviceEndpoint` (OPS_CENTER_SERVICE_HOST/PORT).

import { AI_REQUEST_TIMEOUT_MS } from '@pipeline-builder/ai-core';
import {
  ALL_FEATURE_FLAGS,
  buildContractPath,
  createLogger,
  currentAuditContext,
  errorMessage,
  getServiceAuthHeader,
  InternalHttpClient,
  isValidPermission,
  onBehalfHeaders,
  parseContractResponse,
  PLATFORM_INTERNAL,
  serviceEndpoint,
  SYSTEM_ORG_ID,
} from '@pipeline-builder/api-core';
import type { OnBehalfSubject } from '@pipeline-builder/api-core';
import { Config } from '@pipeline-builder/pipeline-core';

import { DownstreamError, PeerTransportError, type DownstreamErrorDetails, type PeerTransportKind } from './downstream-error.js';
import { config, SERVICE_NAME } from '../config.js';

const logger = createLogger('ask-internal-http');

/** Per-call options. */
export interface CallOptions {
  /**
   * `generation`: the call runs a model downstream (`/pipelines/generate`,
   * `/plugins/generate`, …), so it gets {@link GENERATION_TIMEOUT_MS} instead of
   * the ordinary {@link HTTP_TIMEOUT_MS}.
   */
  generation?: boolean;
  /** An explicit per-call timeout (ms), overriding the one `generation` picks (a turn with less time left than that). */
  timeoutMs?: number;
}

/** The circuit-breaker route class of a delegated generation (api-core `circuitBreakerKey`). */
const GENERATION_BREAKER_CLASS = 'ai-generation';

/** Minimal service client that forwards the caller's Authorization header. */
export interface ServiceClient {
  get(path: string, opts?: CallOptions): Promise<unknown>;
  post(path: string, body: unknown, opts?: CallOptions): Promise<unknown>;
}

// Per-call timeout so a hung downstream service can't wedge the whole SSE turn
// (the tool `execute` runs inside the model's fullStream await). Mirrors the
// bounded external calls in api/pipeline's git-analysis client.
export const HTTP_TIMEOUT_MS = config.http.timeoutMs;

/**
 * Timeout for a DELEGATED generation. The peer runs a model call bounded by
 * `AI_REQUEST_TIMEOUT_MS` (ai-core) and has already reserved — and, once its
 * provider answered, kept — an `aiCalls` slot; giving up before it can finish
 * charges the user for a draft they never see. So: the AI budget plus a margin
 * for the peer's own work (repository analysis, compliance), never below the
 * ordinary timeout.
 */
export const GENERATION_TIMEOUT_MS = Math.max(HTTP_TIMEOUT_MS, AI_REQUEST_TIMEOUT_MS + 30_000);

/**
 * Cap on a downstream response body. A tool result is fed to the model, so a
 * peer answering with an enormous body (a bug, or a list endpoint without a
 * page size) must fail the call rather than buffer it into memory. Generous for
 * any page a tool asks for.
 */
const MAX_RESPONSE_BYTES = config.http.maxResponseBytes;

/**
 * The statuses whose ErrorCode a tool may act on (never the body's text). Not a
 * 404: a peer that hides a switched-off surface answers a plain 404 on purpose
 * (`SUBMISSIONS_DISABLED`), which reads as not found.
 */
const CODE_BEARING_STATUSES: ReadonlySet<number> = new Set([400, 403, 409, 429, 502, 503]);

/** The peer's `code` from an error body, when it is a plain upper-snake identifier. */
function errorCodeOf(body: unknown): string | undefined {
  // api-core `sendError` puts the ErrorCode at the top level.
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
}

/** A short snake_case identifier (a refusal reason), never free text. */
const IDENTIFIER = /^[a-z][a-z0-9_]{0,63}$/;

/** A short, parseable time (a rate limit's `resetAt`, a window's `resumesAt`), never free text. */
const isIsoTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

/**
 * The allowlisted STRUCTURED details of a peer's error: the stored-token offer
 * (`{ available, reason }`), a refusal `reason`, a rate limit's `resetAt` and the
 * Platform model's `resumesAt` —
 * each a boolean, a short identifier or an ISO time, so nothing a peer wrote as
 * text (a message, a stack, SQL, an id) is ever carried. Undefined when none.
 */
function errorDetailsOf(body: unknown): DownstreamErrorDetails | undefined {
  const d = (body as { details?: unknown } | null)?.details;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return undefined;
  const raw = d as Record<string, unknown>;
  const out: DownstreamErrorDetails = {};
  const st = raw.storedToken as { available?: unknown; reason?: unknown } | undefined;
  if (st && typeof st === 'object' && typeof st.available === 'boolean') {
    out.storedToken = { available: st.available, ...(typeof st.reason === 'string' && IDENTIFIER.test(st.reason) ? { reason: st.reason } : {}) };
  }
  if (typeof raw.reason === 'string' && IDENTIFIER.test(raw.reason)) out.reason = raw.reason;
  if (isIsoTime(raw.resetAt)) out.resetAt = raw.resetAt;
  if (isIsoTime(raw.resumesAt)) out.resumesAt = raw.resumesAt;
  return Object.keys(out).length > 0 ? out : undefined;
}

const FEATURE_FLAG_SET: ReadonlySet<string> = new Set(ALL_FEATURE_FLAGS);

/**
 * What a 403 is missing: the PERMISSION or plan FEATURE the shared api-core
 * gates name in their structured `details` (api-core `DENIALS`: `permission` →
 * `{ permission, permissions }`; `feature` → `{ feature }`). Kept only
 * when it is a member of the closed set — a real `Permission`, a real
 * `FeatureFlag` — never the message text. Undefined otherwise.
 */
function forbiddenDetailsOf(body: unknown): Pick<DownstreamErrorDetails, 'permission' | 'feature'> | undefined {
  const d = (body as { details?: unknown } | null)?.details;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return undefined;
  const { permission, feature } = d as { permission?: unknown; feature?: unknown };
  const out: Pick<DownstreamErrorDetails, 'permission' | 'feature'> = {};
  if (typeof permission === 'string' && isValidPermission(permission)) out.permission = permission;
  if (typeof feature === 'string' && FEATURE_FLAG_SET.has(feature)) out.feature = feature;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The longest wait a 429 reports (a day); anything longer is clamped. */
const MAX_RETRY_AFTER_SEC = 86_400;

/**
 * A 429's wait in whole seconds: `Retry-After` (delta-seconds or an HTTP date),
 * else the body's allowlisted `resetAt`. Clamped to 1..{@link MAX_RETRY_AFTER_SEC};
 * undefined when neither parses.
 */
function retryAfterSecOf(header: unknown, resetAt: string | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  let secs: number | undefined;
  if (typeof raw === 'string' && /^\d{1,12}$/.test(raw.trim())) {
    secs = Number(raw.trim());
  } else if (typeof raw === 'string' && raw.length <= 40 && !Number.isNaN(Date.parse(raw))) {
    secs = Math.ceil((Date.parse(raw) - Date.now()) / 1000);
  } else if (resetAt) {
    secs = Math.ceil((Date.parse(resetAt) - Date.now()) / 1000);
  }
  if (secs === undefined || !Number.isFinite(secs)) return undefined;
  return Math.min(MAX_RETRY_AFTER_SEC, Math.max(1, secs));
}

/**
 * What a call that got no usable answer reports, by kind — and nothing else. The
 * transport's own text names the peer (`connect ECONNREFUSED 10.0.3.7:3000`,
 * `Circuit open for pipeline:3000 …`) and the message reaches the model as a
 * tool result, so it can surface in the assistant's reply. api-core's client
 * logs the original for operators.
 */
function transportFailure(err: unknown): { text: string; kind: PeerTransportKind } {
  // api-core's client tags these two (ResponseTooLargeError, CircuitOpenError).
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'RESPONSE_TOO_LARGE') return { text: 'response too large', kind: 'too_large' };
  if (code === 'CIRCUIT_OPEN') return { text: 'unavailable', kind: 'circuit_open' };
  return /timeout|timed out/i.test(errorMessage(err)) ? { text: 'timeout', kind: 'timeout' } : { text: 'unreachable', kind: 'unreachable' };
}

/**
 * @param signal - the turn's own abort signal (client disconnect). It rides
 *   every request, so an abort DESTROYS the in-flight socket (and a call whose
 *   turn already aborted is never sent): the peer sees its client go away and
 *   stops too — a delegated generation is cancelled, not left to run unseen.
 */
function makeClient(host: string, port: number, authHeader: string, onBehalf?: OnBehalfSubject, signal?: AbortSignal): ServiceClient {
  // api-core's shared client: pooled keep-alive sockets, the per-target circuit
  // breaker, and a bounded body. The per-call timeout is passed per request.
  const http = new InternalHttpClient({ host, port, timeout: HTTP_TIMEOUT_MS }, { maxResponseBytes: MAX_RESPONSE_BYTES });
  const call = async (method: 'GET' | 'POST', path: string, body: unknown, opts: CallOptions = {}): Promise<unknown> => {
    // The turn's request id rides every downstream call, so the pipeline/plugin
    // generation, compliance check or quota read a turn caused is correlatable
    // with the `ask.*` audit row in the logs and the downstream audit trail. Read
    // per call from the ambient audit context (the agent's tools run inside it).
    const requestId = currentAuditContext()?.requestId;
    const options = {
      // The marker is minted per call (it expires in 120 s; a turn can run longer).
      headers: { Authorization: authHeader, ...(onBehalf ? onBehalfHeaders(onBehalf) : {}) },
      ...(requestId ? { requestId } : {}),
      timeout: opts.timeoutMs ?? (opts.generation ? GENERATION_TIMEOUT_MS : HTTP_TIMEOUT_MS),
      // A delegated generation's failures (an unusable answer, the Platform
      // model's window closing, one tenant's broken key, a provider brownout)
      // trip their OWN breaker on the peer, never the default one every read tool
      // shares: five failed drafts must not take list/inspect down for everyone.
      ...(opts.generation ? { breakerClass: GENERATION_BREAKER_CLASS } : {}),
      // No automatic retries: every call already sits inside a model turn with its
      // own budget, a GET retried twice at 30 s would triple a hung peer's cost,
      // and a 429 is a quota REFUSAL the tool must report (with its code), not a
      // backoff to sit through.
      maxRetries: 0,
      maxRateLimitRetries: 0,
      ...(signal ? { signal } : {}),
    };
    let res;
    try {
      res = method === 'GET' ? await http.get(path, options) : await http.post(path, body, options);
    } catch (err) {
      // The turn's own abort: its reason, unchanged (the route reads it as one).
      if (signal?.aborted) throw err;
      // The client already logged the original (host, port and error) for operators.
      const failure = transportFailure(err);
      throw new PeerTransportError(`${method} ${path} -> ${failure.text}`, failure.kind);
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      // Status only — never the downstream body. The error text reaches the
      // model as a tool result (and can surface to the user); an internal
      // service's error body can carry stack traces, SQL, internal ids or
      // another request's details. Only the `code` of a CODE_BEARING_STATUSES
      // answer is read (a plain identifier), so a tool can say WHICH limit refused it (see
      // `quotaRefusalMessage`), that the model's answer was unusable
      // (`AI_OUTPUT_INVALID`), that a repository couldn't be read
      // (`REPOSITORY_NOT_ACCESSIBLE`), or that the Platform model is scheduled off
      // (`PLATFORM_MODEL_SCHEDULED_OFF`) or absent (`AI_PROVIDER_REQUIRED`).
      const code = CODE_BEARING_STATUSES.has(res.statusCode) ? errorCodeOf(res.body) : undefined;
      // A code-bearing refusal also keeps its allowlisted structured details (flags
      // and identifiers only — see errorDetailsOf), e.g. the stored-token offer;
      // a 403 the permission or plan feature the shared gate named; a 429 its wait.
      const merged: DownstreamErrorDetails = {
        ...(code ? errorDetailsOf(res.body) : undefined),
        ...(res.statusCode === 403 ? forbiddenDetailsOf(res.body) : undefined),
      };
      if (res.statusCode === 429) {
        const wait = retryAfterSecOf(res.headers?.['retry-after'], merged.resetAt);
        if (wait !== undefined) merged.retryAfterSec = wait;
      }
      const details = Object.keys(merged).length > 0 ? merged : undefined;
      throw new DownstreamError(`${method} ${path} -> ${res.statusCode}`, res.statusCode, code, details);
    }
    return res.body;
  };
  return {
    get: (path, opts) => call('GET', path, undefined, opts),
    post: (path, body, opts) => call('POST', path, body, opts),
  };
}

/** A peer's address. */
interface Endpoint { host: string; port: number }

/**
 * Where each peer is reached: the typed `server.services` config, or, for
 * ops-center (which that config does not carry), api-core's `serviceEndpoint`.
 * Read per client, so a test's config is honoured.
 */
const PEERS = {
  pipeline: () => { const s = Config.get('server').services; return { host: s.pipelineHost, port: s.pipelinePort }; },
  plugin: () => { const s = Config.get('server').services; return { host: s.pluginHost, port: s.pluginPort }; },
  platform: () => { const s = Config.get('server').services; return { host: s.platformHost, port: s.platformPort }; },
  opsCenter: () => serviceEndpoint('ops-center'),
  compliance: () => { const s = Config.get('server').services; return { host: s.complianceHost, port: s.compliancePort }; },
  reporting: () => { const s = Config.get('server').services; return { host: s.reportingHost, port: s.reportingPort }; },
  quota: () => { const s = Config.get('server').services; return { host: s.quotaHost, port: s.quotaPort }; },
  billing: () => { const s = Config.get('server').services; return { host: s.billingHost, port: s.billingPort }; },
} satisfies Record<string, () => Endpoint>;

type PeerClientFactory = (authHeader: string, onBehalf?: OnBehalfSubject, signal?: AbortSignal) => ServiceClient;

/** A factory of clients for `peer` that forward the caller's token. */
function peerClient(peer: keyof typeof PEERS): PeerClientFactory {
  return (authHeader, onBehalf, signal) => {
    const { host, port } = PEERS[peer]();
    return makeClient(host, port, authHeader, onBehalf, signal);
  };
}

/** Client for the pipeline service (`/pipelines/*`), forwarding the user token. */
export const pipelineClient = peerClient('pipeline');

/** Client for the plugin service (`/plugins/*`), forwarding the user token. */
export const pluginClient = peerClient('plugin');

/**
 * Client for the platform service, forwarding the user token.
 *
 * Reachable with a USER token: `/config` (the public instance switches) and
 * `/organization/*` (the caller's own permissions decide). The operations
 * surface (`/observability/*`, `/dashboards`) is NOT platform's — it is served
 * by ops-center, through {@link opsCenterClient}. Platform's `/internal/*` routes are service-token-only
 * and are NOT reachable this way. The ONE internal route this service calls
 * goes through {@link readInstanceEmailStatus}, on ask-agent's own service identity —
 * see the reasoning there.
 */
export const platformClient = peerClient('platform');

/**
 * Client for the ops-center service (`/observability/*` — alert destinations,
 * rules, dashboards), forwarding the user token. Platform does not serve that
 * surface: asking it answers 404 on every call.
 */
export const opsCenterClient = peerClient('opsCenter');

/** Client for the compliance service (`/compliance/*`), forwarding the user token. */
export const complianceClient = peerClient('compliance');

/** Client for the reporting service (`/reports/*`), forwarding the user token. */
export const reportingClient = peerClient('reporting');

/** Client for the quota service (`/quotas`), forwarding the user token. */
export const quotaClient = peerClient('quota');

/**
 * Client for the billing service (`/billing/*` — the org's own usage and spend),
 * forwarding the user token. With `BILLING_ENABLED=false` billing answers 503
 * on every `/billing/*` route; the billing tools are not offered then (the
 * caller profile's `billingEnabled`).
 */
export const billingClient = peerClient('billing');

/**
 * How the instance-wide outbound-email switch reads. Three states, not a
 * boolean: `unknown` is what a diagnostic must say when it could not ask.
 */
export type EmailSwitch = 'enabled' | 'disabled' | 'unknown';

/**
 * Read platform's `GET /internal/notify-email/status` — whether this instance
 * can send email at all (EMAIL_ENABLED).
 *
 * THE EXCEPTION to this module's forward-the-caller's-token rule, and the only
 * one. It is sent with ASK-AGENT'S OWN service token (`wireServiceSecurity('ask-agent')` in
 * index.ts; `SERVICE_NAME=ask-agent` + ask-agent's signing key in every deploy target), not
 * the caller's bearer, because the route is `requireInternalService`. Safe to
 * read on any caller's behalf, and NOT a tenancy hole, because the answer is one
 * instance-wide boolean: no org, no recipient, no provider, nothing the asking
 * member could not be told. Platform's send route does NOT list `ask-agent`, so this
 * identity can read the switch and can never make the instance send mail.
 *
 * Why it matters enough to justify that: `platform/src/utils/email.ts` returns
 * `true` when email is disabled, so every caller — invitations, verification,
 * every notification channel — reports success for a message never attempted.
 * This switch IS the answer to "we configured notifications and nothing
 * arrives", and nothing in the org-facing UI shows it.
 *
 * Uncached on purpose (the plugin service caches its copy 60s): this is read
 * once per diagnosis, and a cached `disabled` served right after an operator
 * turned email ON would be a confidently wrong diagnosis.
 *
 * Never throws — an unreachable platform or a rejected token resolves to
 * `unknown`, which the diagnosis reports AS unknown rather than as disabled.
 */
export async function readInstanceEmailStatus(): Promise<EmailSwitch> {
  try {
    const client = peerClient('platform')(getServiceAuthHeader({ serviceName: SERVICE_NAME, orgId: SYSTEM_ORG_ID, role: 'member' }));
    // Through ask-agent's own client (no retries, the per-call timeout, status → throw),
    // with the path and the reply's shape from the endpoint's contract.
    const status = PLATFORM_INTERNAL.notifyEmailStatus;
    const reply = parseContractResponse(status, await client.get(buildContractPath(status)));
    if (!reply.ok) return 'unknown';
    return reply.value.enabled ? 'enabled' : 'disabled';
  } catch (err) {
    // Logged, because the alternative to a loud failure here is exactly the
    // silent degradation this call was introduced to remove: the diagnosis
    // would quietly fall back to inference and nobody would know.
    logger.warn('Could not read the instance email switch from platform', { error: errorMessage(err) });
    return 'unknown';
  }
}
