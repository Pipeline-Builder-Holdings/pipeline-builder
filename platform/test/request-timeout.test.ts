// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform answers a wedged request 503 at `REQUEST_TIMEOUT_MS`, the same deadline
 * every service built on api-server's `createApp` applies: platform builds its own
 * Express app, so it mounts api-server's `requestTimeout()` itself, and sets the
 * server's `requestTimeout` from the same value. The two export routes run longer.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from '@jest/globals';
import { REQUEST_TIMEOUT_MS, requestTimeout } from '@pipeline-builder/api-server';
import express from 'express';

process.env.JWT_SECRET ||= 'request-timeout-test-secret';
process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('platform request timeout', () => {
  it('answers a handler that sleeps past the limit with a 503', async () => {
    const app = express();
    app.use(requestTimeout(50));
    app.get('/slow', (_req, res) => { setTimeout(() => { if (!res.headersSent) res.json({ late: true }); }, 400); });
    const server = app.listen(0);
    try {
      const { port } = server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${port}/slow`);
      expect(res.status).toBe(503);
      expect((await res.json() as { message: string }).message).toBe('Request timeout');
    } finally {
      server.close();
    }
  });

  it('is mounted in index.ts right after the request id, with the server-side requestTimeout set', () => {
    const index = src('../src/index.ts');
    expect(index).toMatch(/app\.use\(requestIdMiddleware\);\s*\n(?:\s*\/\/.*\n)*\s*app\.use\(requestTimeout\(\)\);/);
    expect(index).toContain('server.requestTimeout = REQUEST_TIMEOUT_MS');
    expect(REQUEST_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('gives both data exports a longer deadline', async () => {
    const { EXPORT_REQUEST_TIMEOUT_MS } = await import('../src/constants/request-timeouts.js');
    const { extendExportTimeout } = await import('../src/middleware/export-timeout.js');
    const set: number[] = [];
    const next = () => set.push(-1);
    extendExportTimeout({ setTimeout: (ms: number) => set.push(ms) } as never, { setTimeout: (ms: number) => set.push(ms) } as never, next);
    expect(set).toEqual([EXPORT_REQUEST_TIMEOUT_MS, EXPORT_REQUEST_TIMEOUT_MS, -1]);
    expect(EXPORT_REQUEST_TIMEOUT_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
    expect(src('../src/routes/user.ts')).toMatch(/router\.get\('\/export',[^;]*extendExportTimeout/);
    expect(src('../src/routes/organization.ts')).toMatch(/router\.get\('\/:id\/export',[^;]*extendExportTimeout/);
  });
});
