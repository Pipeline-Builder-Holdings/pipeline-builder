// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `ask_inflight_requests{kind="ask"}`: the Ask question routes held open, the
 * signal ask-agent is scaled on. Counted at the real `/ask-agent` mount, and
 * given back when the response closes, however it ends.
 */

import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it, expect, beforeAll, afterAll } from '@jest/globals';

process.env.JWT_SECRET ||= 'inflight-test-secret';
delete process.env.REDIS_URL;
delete process.env.REDIS_SENTINELS;

const { createApp } = await import('@pipeline-builder/api-server');
const { trackAskInflight } = await import('../src/services/inflight.js');

let server: Server;
let origin: string;
const releases: Array<() => void> = [];

beforeAll(async () => {
  const { app } = createApp({ enableOpenApi: false });
  app.use('/ask-agent', trackAskInflight);
  const hold = (_req: unknown, res: { end: (s: string) => void }) => { releases.push(() => res.end('ok')); };
  app.post('/ask-agent/agent/stream', hold);
  app.post('/ask-agent/stream', hold);
  app.post('/ask-agent/feedback', hold);
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); });

const gauge = async () => Number(/ask_inflight_requests\{[^}]*kind="ask"[^}]*\} (\d+)/.exec(await (await fetch(`${origin}/metrics`)).text())?.[1] ?? -1);
const wait = async (n: number) => { while (releases.length < n) await new Promise((done) => setTimeout(done, 5)); };

it('counts the question routes while they are open, not the panel\'s other calls, and gives each back on close', async () => {
  const agent = fetch(`${origin}/ask-agent/agent/stream`, { method: 'POST' });
  const howTo = fetch(`${origin}/ask-agent/stream`, { method: 'POST' });
  const feedback = fetch(`${origin}/ask-agent/feedback`, { method: 'POST' });
  await wait(3);
  expect(await gauge()).toBe(2);
  for (const release of releases) release();
  await Promise.all([agent, howTo, feedback].map(async (p) => (await p).text()));
  await new Promise((done) => setTimeout(done, 20));
  expect(await gauge()).toBe(0);
});

it('app-routes mounts it on /ask-agent ahead of the question routers', () => {
  const src = readFileSync(new URL('../src/app-routes.ts', import.meta.url), 'utf8');
  const mount = src.indexOf("app.use('/ask-agent', trackAskInflight)");
  expect(mount).toBeGreaterThan(0);
  expect(mount).toBeLessThan(src.indexOf('createAskRoutes(quotaService)'));
});
