// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A streamed AI response that stalls, or ends without its `[DONE]` frame, must
 * end in an error — never leave the UI pending forever, nor pass a cut-off
 * answer off as complete.
 */

import { describe, it, expect, jest, beforeAll, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { ApiCore } from '../src/lib/api/core';
import { ApiError } from '../src/lib/api/errors';
import { config } from '../src/lib/config';
import { formatAIError } from '../src/lib/ai-errors';

const realFetch = global.fetch;
beforeAll(async () => {
  // jsdom has no TextDecoder/TextEncoder; the stream reader needs one.
  const util = await import('node:util');
  globalThis.TextDecoder ??= util.TextDecoder as unknown as typeof TextDecoder;
  globalThis.TextEncoder ??= util.TextEncoder as unknown as typeof TextEncoder;
});
afterEach(() => {
  global.fetch = realFetch;
  jest.useRealTimers();
});

const abortError = () => new DOMException('Aborted', 'AbortError');

/**
 * A fetch whose body yields `chunks` and then either ends (`end: true`) or goes
 * quiet until the request is aborted. Every pending promise honours the
 * request's abort signal, the way a real fetch does.
 */
function serveStream(chunks: string[], { end }: { end: boolean }): { signal: () => AbortSignal | undefined } {
  let requestSignal: AbortSignal | undefined;
  const queue = chunks.map((c) => new TextEncoder().encode(c));
  global.fetch = jest.fn<AnyFn>(async (_url: unknown, init: RequestInit) => {
    requestSignal = init.signal ?? undefined;
    const body = {
      getReader: () => ({
        read: () => {
          const next = queue.shift();
          if (next) return Promise.resolve({ done: false, value: next });
          if (end) return Promise.resolve({ done: true, value: undefined });
          return new Promise((_resolve, reject) => {
            requestSignal?.addEventListener('abort', () => reject(abortError()));
          });
        },
        releaseLock: () => undefined,
      }),
    };
    return { status: 200, ok: true, body, headers: new Headers(), json: async () => ({}) } as unknown as Response;
  }) as unknown as typeof fetch;
  return { signal: () => requestSignal };
}

/** Drain a stream, collecting its events and the error it ended with. */
async function drain(stream: AsyncGenerator<unknown>): Promise<{ events: unknown[]; error: unknown }> {
  const events: unknown[] = [];
  try {
    for await (const e of stream) events.push(e);
    return { events, error: undefined };
  } catch (error) {
    return { events, error };
  }
}

describe('streamRequest — stall timeouts', () => {
  it('gives up with STREAM_TIMEOUT when the response headers never arrive', async () => {
    jest.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    global.fetch = jest.fn<AnyFn>((_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
      requestSignal = init.signal ?? undefined;
      requestSignal?.addEventListener('abort', () => reject(abortError()));
    })) as unknown as typeof fetch;

    const result = drain(new ApiCore().streamRequest('/api/ai/generate', {}));
    await jest.advanceTimersByTimeAsync(config.apiRequestTimeoutMs + 1);
    const { error } = await result;

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ statusCode: 504, code: 'STREAM_TIMEOUT' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('gives up with STREAM_TIMEOUT when the body goes quiet mid-answer, keeping what streamed', async () => {
    jest.useFakeTimers();
    const served = serveStream(['data: {"type":"token","data":"Hel"}\n\n'], { end: false });

    const result = drain(new ApiCore().streamRequest('/api/ask', {}));
    // Just short of the idle limit nothing has happened yet...
    await jest.advanceTimersByTimeAsync(config.streamIdleTimeoutMs - 1_000);
    expect(served.signal()?.aborted).toBe(false);
    // ...past it, the request is aborted and the stream fails.
    await jest.advanceTimersByTimeAsync(2_000);
    const { events, error } = await result;

    expect(events).toEqual([{ type: 'token', data: 'Hel' }]);
    expect(error).toMatchObject({ statusCode: 504, code: 'STREAM_TIMEOUT' });
    expect(served.signal()?.aborted).toBe(true);
  });

  it('a caller abort still surfaces as the abort, not a timeout', async () => {
    serveStream([], { end: false });
    const caller = new AbortController();
    const result = drain(new ApiCore().streamRequest('/api/ask', {}, { signal: caller.signal }));
    await new Promise((r) => setTimeout(r, 0));
    caller.abort();
    expect((await result).error).toMatchObject({ name: 'AbortError' });
  });
});

describe('streamRequest — a stream that ends without [DONE]', () => {
  it('throws STREAM_TRUNCATED after yielding what arrived', async () => {
    serveStream(['data: {"type":"token","data":"Step 1: "}\n\n'], { end: true });
    const { events, error } = await drain(new ApiCore().streamRequest('/api/ask', {}));
    expect(events).toEqual([{ type: 'token', data: 'Step 1: ' }]);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ statusCode: 502, code: 'STREAM_TRUNCATED' });
  });

  it('a [DONE] frame ends it normally', async () => {
    serveStream(['data: {"type":"token","data":"ok"}\n\n', 'data: [DONE]\n\n'], { end: true });
    const { events, error } = await drain(new ApiCore().streamRequest('/api/ask', {}));
    expect(events).toEqual([{ type: 'token', data: 'ok' }]);
    expect(error).toBeUndefined();
  });

  it('an error event is terminal: the server ends without [DONE] and that is not a truncation', async () => {
    serveStream(['data: {"type":"error","code":"AI_BUSY","message":"busy"}\n\n'], { end: true });
    const { events, error } = await drain(new ApiCore().streamRequest('/api/ask', {}));
    expect(events).toEqual([{ type: 'error', code: 'AI_BUSY', message: 'busy' }]);
    expect(error).toBeUndefined();
  });
});

describe('formatAIError — stream failures', () => {
  it('says the assistant stopped responding, and that the answer was cut off', () => {
    expect(formatAIError(new ApiError('x', 504, 'STREAM_TIMEOUT'), 'fallback')).toBe('The assistant stopped responding. Try again.');
    expect(formatAIError(new ApiError('x', 502, 'STREAM_TRUNCATED'), 'fallback')).toBe('The answer was cut off before it finished. Try again.');
  });
});
