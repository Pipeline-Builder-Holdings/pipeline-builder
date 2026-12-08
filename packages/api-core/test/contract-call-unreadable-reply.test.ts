// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `callInternal` against a REAL local server: a peer that answered 2xx with a
 * body the client cannot read (not JSON, or over the size cap) DID receive and
 * act on the request. That must read as `invalid-response` (delivered, reply
 * unreadable), never as `unreachable` (nothing known, retry) — a caller that
 * retries on `unreachable` would otherwise send the same request twice.
 */

import * as http from 'http';
import type { AddressInfo } from 'net';
import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { z } from 'zod';

jest.unstable_mockModule('../src/utils/logger.js', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

const { InternalHttpClient, createSafeClient, destroySharedHttpAgents } = await import('../src/services/http-client.js');
const { resetCircuitBreakers } = await import('../src/services/circuit-breaker.js');
const { callInternal } = await import('../src/contracts/call.js');
const { defineInternalEndpoint } = await import('../src/contracts/define.js');

const NOTIFY = defineInternalEndpoint({
  id: 'svc.notify',
  service: 'svc',
  method: 'POST',
  path: '/internal/notify/:kind',
  callers: ['a'],
  auth: 'service token',
  params: z.object({ kind: z.string().min(1) }),
  body: z.object({ n: z.number() }),
  response: z.object({ id: z.string() }),
});

let server: http.Server;
let port: number;
let hits: Record<string, number> = {};
const BIG = JSON.stringify({ data: { id: 'x'.repeat(4096) } });
const routes: Record<string, (res: http.ServerResponse) => void> = {
  'html-200': (res) => { res.writeHead(201, { 'Content-Type': 'text/html' }); res.end('<html>stored</html>'); },
  'html-302': (res) => { res.writeHead(302, { 'Content-Type': 'text/html' }); res.end('<html>moved</html>'); },
  'big-200': (res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(BIG); },
  'big-503': (res) => { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(BIG); },
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const kind = (req.url ?? '').split('/').pop() ?? '';
    hits[kind] = (hits[kind] ?? 0) + 1;
    req.resume();
    req.on('end', () => (routes[kind] ?? ((r: http.ServerResponse) => { r.writeHead(404); r.end('{}'); }))(res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  destroySharedHttpAgents();
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { resetCircuitBreakers(); hits = {}; });

const cfg = () => ({ host: '127.0.0.1', port, timeout: 2_000 });
const clients = () => [
  ['safe client', createSafeClient(cfg(), { maxResponseBytes: 1024 })],
  ['raw client', new InternalHttpClient(cfg(), { maxResponseBytes: 1024 })],
] as const;

describe('a delivered request whose reply cannot be read', () => {
  it.each(['html-200', 'big-200'])('%s reads as invalid-response (delivered), not unreachable, from either client', async (kind) => {
    for (const [name, c] of clients()) {
      const result = await callInternal(c, NOTIFY, { params: { kind }, body: { n: 1 } });
      expect({ name, result }).toMatchObject({ name, result: { ok: false, reason: 'invalid-response', status: kind === 'html-200' ? 201 : 200 } });
    }
    expect(hits[kind]).toBe(2); // one delivery per client: no retry
  });

  it('an unreadable non-2xx is a status failure with an empty body (its status still drives the caller)', async () => {
    for (const [, c] of clients()) {
      await expect(callInternal(c, NOTIFY, { params: { kind: 'html-302' }, body: { n: 1 } }))
        .resolves.toMatchObject({ ok: false, reason: 'status', status: 302, body: {} });
      await expect(callInternal(c, NOTIFY, { params: { kind: 'big-503' }, body: { n: 1 }, options: { maxRetries: 0 } }))
        .resolves.toMatchObject({ ok: false, reason: 'status', status: 503, body: {} });
    }
  });

  it('a safe client still reports a real transport failure as unreachable', async () => {
    const dead = createSafeClient({ host: '127.0.0.1', port: 1, timeout: 500 });
    await expect(callInternal(dead, NOTIFY, { params: { kind: 'x' }, body: { n: 1 }, options: { maxRetries: 0 } }))
      .resolves.toEqual({ ok: false, reason: 'unreachable' });
  });
});
