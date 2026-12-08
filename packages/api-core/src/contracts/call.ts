// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CLIENT half of an internal endpoint contract: one typed call over the
 * shared {@link InternalHttpClient} (or a `createSafeClient` wrapper).
 *
 * `callInternal` builds the path from the contract, validates the body it is
 * about to send (sending a body the contract rejects is a programming error, so
 * it throws {@link ContractRequestError} rather than earning a 400 at runtime),
 * and parses a 2xx reply's `data` with the contract's response schema.
 *
 * It does NOT decide what a failure means — that is each caller's policy (fail
 * open, fail closed, retry with the same idempotency key, treat a timeout as an
 * unknown outcome). So it never throws for a non-2xx or an unreadable reply; it
 * returns an {@link InternalCallResult} naming which of those happened.
 *
 * A peer that ANSWERED with a body the client cannot read (not JSON —
 * {@link InvalidResponseBodyError} — or over the size cap —
 * {@link ResponseTooLargeError}) received the request: a 2xx becomes
 * `invalid-response` and any other status a `status` failure with body `{}`,
 * from either kind of client. Reporting it as `unreachable` would make a
 * retrying caller deliver the same request twice. A real transport failure
 * (timeout, abort, open breaker, connection error) propagates from a throwing
 * client and yields `reason: 'unreachable'` from a `createSafeClient` one.
 */

import type { IncomingHttpHeaders } from 'node:http';
import type { z } from 'zod';
import {
  buildContractPath,
  type ContractResponse,
  type InternalEndpointContract,
  type QueryValue,
} from './define.js';
import type {
  DeleteRequestOptions,
  HttpClientResponse,
  InvalidResponseBodyError,
  RequestOptions,
  ResponseTooLargeError,
} from '../services/http-client.js';
import { SAFE_CLIENT_INNER } from '../services/safe-client-inner.js';
import { createLogger } from '../utils/logger.js';
import { validate } from '../validation/middleware.js';

const logger = createLogger('contract-call');

/**
 * What `callInternal` needs from a client: the four verbs of
 * `InternalHttpClient`, or of `createSafeClient` (which resolves `null` instead
 * of throwing).
 */
export interface ContractHttpClient {
  get<T>(path: string, options?: RequestOptions): Promise<HttpClientResponse<T> | null>;
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<HttpClientResponse<T> | null>;
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<HttpClientResponse<T> | null>;
  delete<T>(path: string, options?: DeleteRequestOptions): Promise<HttpClientResponse<T> | null>;
}

/** What one `callInternal` needs: path params, query, body, and request options. */
export interface InternalCallInput<C extends InternalEndpointContract> {
  params?: Record<string, string | number>;
  query?: Record<string, QueryValue>;
  /** The JSON body, validated against the contract's `body` schema before sending. */
  body?: z.input<NonNullable<C['body']>>;
  /** Passed through to the client (headers, timeout, retries, signal, …). */
  options?: RequestOptions;
}

/** The outcome of one internal call. Only `ok: true` carries parsed data. */
export type InternalCallResult<R> =
  /** 2xx, and the reply's `data` matched the response schema. */
  | { ok: true; status: number; headers: IncomingHttpHeaders; data: R; body: unknown }
  /** A safe client swallowed a transport failure (nothing is known about the outcome). */
  | { ok: false; reason: 'unreachable' }
  /** A non-2xx status. `body` is the parsed error envelope (`{}` when unreadable). */
  | { ok: false; reason: 'status'; status: number; headers: IncomingHttpHeaders; body: unknown }
  /**
   * A 2xx — the request was DELIVERED — whose `data` did not match the response
   * schema, or whose body could not be read at all (not JSON, over the size
   * cap; `body` is then `undefined`). Never retry it as if it were lost.
   */
  | { ok: false; reason: 'invalid-response'; status: number; headers: IncomingHttpHeaders; body: unknown; error: string };

/** The caller tried to send a body (or params) its own contract rejects. */
export class ContractRequestError extends Error {
  readonly code = 'CONTRACT_REQUEST_INVALID';
  constructor(readonly contractId: string, detail: string) {
    super(`Invalid request for internal endpoint ${contractId}: ${detail}`);
    this.name = 'ContractRequestError';
  }
}

/** The success envelope's `data`, or `undefined` when the body has no `data` key. */
function envelopeData(body: unknown): unknown {
  if (body && typeof body === 'object' && 'data' in body) return (body as { data?: unknown }).data;
  return undefined;
}

/**
 * Parse a reply's `data` with the contract's response schema. Exported for
 * callers that already hold a response (and for the contract tests).
 */
export function parseContractResponse<C extends InternalEndpointContract>(
  contract: C, body: unknown,
): { ok: true; value: ContractResponse<C> } | { ok: false; error: string } {
  const result = validate(envelopeData(body), contract.response);
  return result.ok ? { ok: true, value: result.value as ContractResponse<C> } : { ok: false, error: result.error };
}

/**
 * Call an internal endpoint through its contract. See the module comment for
 * what throws and what is returned.
 */
export async function callInternal<C extends InternalEndpointContract>(
  client: ContractHttpClient,
  contract: C,
  input: InternalCallInput<C> = {},
): Promise<InternalCallResult<ContractResponse<C>>> {
  let path: string;
  try {
    path = buildContractPath(contract, input.params, input.query);
  } catch (err) {
    throw new ContractRequestError(contract.id, (err as Error).message);
  }

  let body: unknown;
  if (contract.body) {
    const parsed = validate(input.body ?? {}, contract.body);
    if (!parsed.ok) throw new ContractRequestError(contract.id, parsed.error);
    body = parsed.value;
  }

  // A safe client's `null` hides WHY the call failed; call its throwing client
  // so an answered-but-unreadable reply is not mistaken for a lost request.
  const inner = (client as Partial<Record<typeof SAFE_CLIENT_INNER, ContractHttpClient>>)[SAFE_CLIENT_INNER];
  let response: HttpClientResponse<unknown> | null;
  try {
    response = await send(inner ?? client, contract, path, body, input.options);
  } catch (err) {
    if (isUnreadableReply(err)) {
      const { statusCode: status, headers } = err;
      if (status >= 200 && status < 300) {
        return { ok: false, reason: 'invalid-response', status, headers, body: undefined, error: err.message };
      }
      return { ok: false, reason: 'status', status, headers, body: {} };
    }
    if (!inner) throw err;
    logger.debug('Internal call failed, reporting unreachable', { contract: contract.id, path, error: (err as Error).message });
    return { ok: false, reason: 'unreachable' };
  }

  if (!response) return { ok: false, reason: 'unreachable' };
  const { statusCode: status, headers } = response;
  if (status < 200 || status >= 300) return { ok: false, reason: 'status', status, headers, body: response.body };
  const parsed = parseContractResponse(contract, response.body);
  if (!parsed.ok) return { ok: false, reason: 'invalid-response', status, headers, body: response.body, error: parsed.error };
  return { ok: true, status, headers, data: parsed.value, body: response.body };
}

function send(
  client: ContractHttpClient, contract: InternalEndpointContract, path: string, body: unknown, options: RequestOptions | undefined,
): Promise<HttpClientResponse<unknown> | null> {
  switch (contract.method) {
    case 'GET': return client.get<unknown>(path, options);
    case 'POST': return client.post<unknown>(path, body, options);
    case 'PUT': return client.put<unknown>(path, body, options);
    case 'DELETE': return client.delete<unknown>(path, options as DeleteRequestOptions);
  }
}

/**
 * The peer ANSWERED, but its body could not be read: {@link InvalidResponseBodyError}
 * or {@link ResponseTooLargeError}, matched on their `code` (a value import of the
 * classes would tie every test that mocks the HTTP client module to them).
 */
function isUnreadableReply(err: unknown): err is InvalidResponseBodyError | ResponseTooLargeError {
  const e = err as { code?: unknown; statusCode?: unknown } | null;
  return (e?.code === 'INVALID_RESPONSE_BODY' || e?.code === 'RESPONSE_TOO_LARGE') && typeof e.statusCode === 'number';
}
