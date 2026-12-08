// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-request access line `createApp` writes on `finish` must name the
 * request's FULL path. Express strips a router's mount prefix from `req.url`
 * while the router runs and only restores it when the router calls `next()` —
 * a handler that answers inside the router never does, so at `finish`
 * `req.path` was the mount-relative remainder: every `GET /pipelines/abc` was
 * logged as `GET /abc`. The query string stays out (a `?ticket=` must not be
 * persisted on every request).
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import express from 'express';
import { apiCoreMock } from './helpers/mock-api-core.js';

process.env.NODE_ENV = 'test';

const accessLines: Array<{ message: string; meta: { path?: string } }> = [];
const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  ...actualApiCore,
  createLogger: (name: string) => ({
    info: (message: string, meta: { path?: string }) => { if (name === 'request-duration') accessLines.push({ message, meta }); },
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

const { createApp } = await import('../src/api/app-factory.js');

describe('request-duration access line', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const { app } = createApp({ enableRateLimit: false, enableOpenApi: false, enableHelmet: false });
    const router = express.Router();
    router.get('/:id', (_req, res) => { res.json({ ok: true }); });
    app.use('/pipelines', router);
    await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('REGRESSION: logs the full path of a request answered inside a mounted router, without its query', async () => {
    const res = await fetch(`${base}/pipelines/abc?ticket=not-for-logs`);
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20)); // `finish` fires after the body is flushed
    const line = accessLines.at(-1);
    expect(line?.meta.path).toBe('/pipelines/abc');
    expect(line?.message).toMatch(/^GET \/pipelines\/abc 200 \d+ms$/);
    expect(JSON.stringify(accessLines)).not.toContain('not-for-logs');
  });
});
