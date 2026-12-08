// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What `createApp` answers for an error NO route handler caught — an async
 * handler outside `withRoute` that rejects, a body the JSON parser refuses — and
 * for a path nothing matched.
 *
 * Express's own final handler renders such an error as an HTML page, and under
 * any NODE_ENV other than `production` (local compose, a dev or staging stack)
 * that page is the error's full STACK TRACE: source paths, dependency versions
 * and the error's message — a drizzle query error's SQL and bound parameters
 * included. The app's terminal handler answers the standard JSON error envelope
 * instead and keeps all of that in the server log.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

// The environment in which Express's default handler leaks the stack.
process.env.NODE_ENV = 'development';

const loggedErrors: Array<[string, unknown]> = [];
const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  ...actualApiCore,
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: (message: string, meta: unknown) => { loggedErrors.push([message, meta]); },
  }),
}));

const { createApp } = await import('../src/api/app-factory.js');
const { NotFoundError } = actualApiCore as { NotFoundError: new (m: string) => Error };

/** A drizzle-style query error: the SQL and its bound values ride in the message. */
const queryError = (): Error => new Error('Failed query: select * from users where email = $1\nparams: victim@example.test');

describe('createApp terminal error handler', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const { app } = createApp({ enableRateLimit: false, enableOpenApi: false, enableHelmet: false });
    app.get('/boom', async () => { throw queryError(); });
    app.get('/gone', async () => { throw new NotFoundError('Widget not found'); });
    app.post('/echo', (req, res) => { res.json({ got: req.body }); });
    await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('answers an uncaught handler error with a generic JSON 500 — no stack, no SQL, no params', async () => {
    const res = await fetch(`${base}/boom`);
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const text = await res.text();
    expect(text).not.toMatch(/Failed query|victim@example|params:|\bat .*\.(ts|js):\d+/);
    const body = JSON.parse(text) as { success: boolean; code: string; message: string };
    expect(body.success).toBe(false);
    expect(body.code).toBe('INTERNAL_ERROR');
    // Logged server-side, sanitized like every other request error.
    const logged = JSON.stringify(loggedErrors);
    expect(logged).toContain('database query failed');
    expect(logged).not.toContain('victim@example');
  });

  it('maps an uncaught AppError to its own status and code', async () => {
    const res = await fetch(`${base}/gone`);
    expect(res.status).toBe(404);
    const body = await res.json() as { code: string; message: string };
    expect(body.message).toBe('Widget not found');
  });

  it('answers a malformed JSON body with a JSON 400, not the parser stack', async () => {
    const res = await fetch(`${base}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":',
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const text = await res.text();
    expect(text).not.toMatch(/SyntaxError|node_modules|\bat /);
    expect((JSON.parse(text) as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('answers an over-limit body with a JSON 413', async () => {
    const res = await fetch(`${base}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ blob: 'x'.repeat(2 * 1024 * 1024) }),
    });
    expect(res.status).toBe(413);
    expect((await res.json() as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('answers an unmatched path with a JSON 404', async () => {
    const res = await fetch(`${base}/no/such/route`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect((await res.json() as { code: string }).code).toBe('NOT_FOUND');
  });
});
