// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-turn read cache (services/turn-read-cache.ts): one turn's tools that
 * read the same peer path share one request.
 *
 * What it must never do is change what a tool sees: every caller gets its own
 * copy, a failure is not remembered, a call with options (a trimmed timeout, a
 * generation) and every POST go straight to the peer, and nothing outlives the
 * turn. Its memory is bounded (entries and body size), and its metric labels
 * are fixed.
 *
 * Then the two shared reads the cache exists for, run through the REAL tools:
 * `inspect_pipeline` then `propose_pipeline_edit` on one id, and two tools
 * called in the same model step (the AI SDK runs them concurrently).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

import { aiCoreWithIdentityTool, harnessDeps, recordingClients, type RecordedCall, type ToolEntry } from './helpers/tool-harness.js';

const incCounter = jest.fn<(name: string, labels?: Record<string, string>, value?: number) => void>();
const actualApiServer = jest.requireActual('@pipeline-builder/api-server') as Record<string, unknown>;
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { ...actualApiServer, incCounter: (...a: [string, Record<string, string>?, number?]) => incCounter(...a) }));
jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { cachedClient, TurnReadCache, TURN_READ_CACHE_MAX_ENTRIES, TURN_READ_CACHE_MAX_BODY_CHARS } = await import('../src/services/turn-read-cache.js');
const { buildAgentTools } = await import('../src/services/agent-tools.js');

/** A raw client whose GET answers `reply(path)` and counts every request. */
function rawClient(reply: (path: string) => Promise<unknown> = async (path) => ({ data: { path } })) {
  return { get: jest.fn<AnyFn>(async (path: string) => reply(path)), post: jest.fn<AnyFn>(async () => ({ data: { posted: true } })) };
}
const cacheSeries = () => incCounter.mock.calls.filter((c) => c[0] === 'ask_read_cache_total').map((c) => c[1]);

beforeEach(() => { incCounter.mockClear(); });

describe('TurnReadCache through cachedClient', () => {
  it('answers a repeated GET of the same path from the first request', async () => {
    const raw = rawClient();
    const client = cachedClient(raw, 'pipeline', new TurnReadCache());
    expect(await client.get('/pipelines/p-1')).toEqual({ data: { path: '/pipelines/p-1' } });
    expect(await client.get('/pipelines/p-1')).toEqual({ data: { path: '/pipelines/p-1' } });
    expect(raw.get).toHaveBeenCalledTimes(1);
    expect(raw.get).toHaveBeenCalledWith('/pipelines/p-1');
    expect(cacheSeries()).toEqual([{ service: 'pipeline', result: 'miss' }, { service: 'pipeline', result: 'hit' }]);
  });

  it('keys on the exact path string, query included', async () => {
    const raw = rawClient();
    const client = cachedClient(raw, 'pipeline', new TurnReadCache());
    await client.get('/pipelines?limit=5');
    await client.get('/pipelines?limit=50');
    await client.get('/pipelines?limit=5');
    expect(raw.get.mock.calls.map((c) => c[0])).toEqual(['/pipelines?limit=5', '/pipelines?limit=50']);
  });

  it('keys on the service: the same path on two peers is two reads', async () => {
    const cache = new TurnReadCache();
    const a = rawClient();
    const b = rawClient();
    await cachedClient(a, 'plugin', cache).get('/x');
    await cachedClient(b, 'compliance', cache).get('/x');
    expect(a.get).toHaveBeenCalledTimes(1);
    expect(b.get).toHaveBeenCalledTimes(1);
  });

  it('shares the in-flight request between concurrent callers', async () => {
    let release!: (v: unknown) => void;
    const raw = rawClient(() => new Promise((r) => { release = r; }));
    const client = cachedClient(raw, 'quota', new TurnReadCache());
    const first = client.get('/quotas');
    const second = client.get('/quotas');
    release({ data: { n: 1 } });
    expect(await Promise.all([first, second])).toEqual([{ data: { n: 1 } }, { data: { n: 1 } }]);
    expect(raw.get).toHaveBeenCalledTimes(1);
  });

  it('does not keep a failure: concurrent waiters share it, the next call asks again', async () => {
    let fail = true;
    let reject!: (e: unknown) => void;
    const raw = rawClient(async () => {
      if (fail) return new Promise((_r, rej) => { reject = rej; });
      return { data: { ok: true } };
    });
    const client = cachedClient(raw, 'plugin', new TurnReadCache());
    const first = client.get('/plugins/installs');
    const second = client.get('/plugins/installs');
    await Promise.resolve();
    await Promise.resolve();
    const boom = new Error('peer down');
    reject(boom);
    await expect(first).rejects.toBe(boom);
    await expect(second).rejects.toBe(boom);
    fail = false;
    expect(await client.get('/plugins/installs')).toEqual({ data: { ok: true } });
    expect(raw.get).toHaveBeenCalledTimes(2);
  });

  it('gives every caller its own copy: one mutating its result changes nobody else\'s', async () => {
    const raw = rawClient(async () => ({ data: { pipeline: { name: 'a', stages: [{ id: 's1' }] } } }));
    const client = cachedClient(raw, 'pipeline', new TurnReadCache());
    const first = await client.get('/pipelines/p-1') as { data: { pipeline: { name: string; stages: Array<{ id: string }> } } };
    first.data.pipeline.name = 'mutated';
    first.data.pipeline.stages.push({ id: 'evil' });
    const second = await client.get('/pipelines/p-1');
    expect(second).toEqual({ data: { pipeline: { name: 'a', stages: [{ id: 's1' }] } } });
    const third = await client.get('/pipelines/p-1') as { data: unknown };
    (third.data as Record<string, unknown>).pipeline = null;
    expect(await client.get('/pipelines/p-1')).toEqual({ data: { pipeline: { name: 'a', stages: [{ id: 's1' }] } } });
    expect(raw.get).toHaveBeenCalledTimes(1);
  });

  it('sends a GET carrying options straight to the peer, options intact (a trimmed timeout must not be shared)', async () => {
    const raw = rawClient();
    const client = cachedClient(raw, 'pipeline', new TurnReadCache());
    await client.get('/pipelines/p-1');
    await client.get('/pipelines/p-1', { timeoutMs: 5 });
    await client.get('/pipelines/p-1', { generation: true });
    await client.get('/pipelines/p-1', {});
    expect(raw.get.mock.calls).toEqual([['/pipelines/p-1'], ['/pipelines/p-1', { timeoutMs: 5 }], ['/pipelines/p-1', { generation: true }], ['/pipelines/p-1', {}]]);
    expect(cacheSeries().map((l) => l?.result)).toEqual(['miss', 'skip', 'skip', 'skip']);
  });

  it('never caches platform /config', async () => {
    const raw = rawClient();
    const client = cachedClient(raw, 'platform', new TurnReadCache());
    await client.get('/config');
    await client.get('/config');
    await client.get('/config?x=1');
    await client.get('/config?x=1');
    expect(raw.get).toHaveBeenCalledTimes(4);
    expect(cacheSeries().map((l) => l?.result)).toEqual(['skip', 'skip', 'skip', 'skip']);
  });

  it('passes every POST through, and a POST does not fill the cache for a GET', async () => {
    const raw = rawClient();
    const client = cachedClient(raw, 'compliance', new TurnReadCache());
    await client.post('/compliance/check', { a: 1 });
    await client.post('/compliance/check', { a: 1 }, { timeoutMs: 9 });
    expect(raw.post.mock.calls).toEqual([['/compliance/check', { a: 1 }], ['/compliance/check', { a: 1 }, { timeoutMs: 9 }]]);
    await client.get('/compliance/check');
    expect(raw.get).toHaveBeenCalledTimes(1);
    expect(cacheSeries().map((l) => l?.result)).toEqual(['miss']);
  });

  it(`keeps at most ${16} entries, evicting the oldest first`, async () => {
    expect(TURN_READ_CACHE_MAX_ENTRIES).toBe(16);
    const raw = rawClient();
    const client = cachedClient(raw, 'reporting', new TurnReadCache());
    for (let i = 0; i <= TURN_READ_CACHE_MAX_ENTRIES; i++) await client.get(`/reports/${i}`);
    expect(raw.get).toHaveBeenCalledTimes(TURN_READ_CACHE_MAX_ENTRIES + 1);
    // The newest 16 are still held; the first was evicted.
    for (let i = 1; i <= TURN_READ_CACHE_MAX_ENTRIES; i++) await client.get(`/reports/${i}`);
    expect(raw.get).toHaveBeenCalledTimes(TURN_READ_CACHE_MAX_ENTRIES + 1);
    await client.get('/reports/0');
    expect(raw.get).toHaveBeenCalledTimes(TURN_READ_CACHE_MAX_ENTRIES + 2);
  });

  it('does not keep a body over 256 KiB, and keeps one at the limit', async () => {
    expect(TURN_READ_CACHE_MAX_BODY_CHARS).toBe(256 * 1024);
    // `{"d":"…"}` is 8 characters of JSON around the string.
    const big = { d: 'x'.repeat(TURN_READ_CACHE_MAX_BODY_CHARS - 8 + 1) };
    const atLimit = { d: 'x'.repeat(TURN_READ_CACHE_MAX_BODY_CHARS - 8) };
    expect(JSON.stringify(atLimit).length).toBe(TURN_READ_CACHE_MAX_BODY_CHARS);
    const raw = rawClient(async (path) => (path === '/big' ? big : atLimit));
    const client = cachedClient(raw, 'billing', new TurnReadCache());
    expect(await client.get('/big')).toEqual(big);
    expect(await client.get('/big')).toEqual(big);
    expect(raw.get).toHaveBeenCalledTimes(2);
    await client.get('/limit');
    await client.get('/limit');
    expect(raw.get).toHaveBeenCalledTimes(3);
  });

  it('reuses nothing across turns: each turn has its own cache', async () => {
    const raw = rawClient();
    await cachedClient(raw, 'pipeline', new TurnReadCache()).get('/pipelines/p-1');
    await cachedClient(raw, 'pipeline', new TurnReadCache()).get('/pipelines/p-1');
    expect(raw.get).toHaveBeenCalledTimes(2);
  });

  it('labels its metric with the service and hit, miss or skip only', async () => {
    const services = ['pipeline', 'plugin', 'platform', 'ops-center', 'compliance', 'reporting', 'quota', 'billing'] as const;
    const cache = new TurnReadCache();
    for (const s of services) {
      const client = cachedClient(rawClient(), s, cache);
      await client.get('/a');
      await client.get('/a');
      await client.get('/a', { timeoutMs: 1 });
    }
    const labels = cacheSeries();
    expect(new Set(labels.map((l) => Object.keys(l ?? {}).sort().join(',')))).toEqual(new Set(['result,service']));
    expect(new Set(labels.map((l) => l?.service))).toEqual(new Set(services));
    expect(new Set(labels.map((l) => l?.result))).toEqual(new Set(['hit', 'miss', 'skip']));
  });
});

describe('the cache under the real tools', () => {
  const PIPELINE = { data: { pipeline: { id: 'p-1', orgId: 'org-1', pipelineName: 'app', project: 'demo', description: 'd', keywords: [], props: { stages: [] }, updatedAt: '2026-12-01T00:00:00.000Z' } } };

  /** The tools of ONE turn: recording clients, each wrapped as agent.ts wraps them. */
  function turnTools(calls: RecordedCall[]) {
    const raw = recordingClients(calls, () => async (call) => (call.method === 'GET' && call.path === '/pipelines/p-1' ? structuredClone(PIPELINE) : { data: {} }));
    const cache = new TurnReadCache();
    const wrapped = {
      pipeline: cachedClient(raw.pipeline as never, 'pipeline', cache),
      plugin: cachedClient(raw.plugin as never, 'plugin', cache),
      platform: cachedClient(raw.platform as never, 'platform', cache),
      opsCenter: cachedClient(raw.opsCenter as never, 'ops-center', cache),
      compliance: cachedClient(raw.compliance as never, 'compliance', cache),
      reporting: cachedClient(raw.reporting as never, 'reporting', cache),
      quota: cachedClient(raw.quota as never, 'quota', cache),
      billing: cachedClient(raw.billing as never, 'billing', cache),
    };
    return buildAgentTools(harnessDeps(wrapped) as never) as unknown as Record<string, ToolEntry>;
  }
  const pipelineReads = (calls: RecordedCall[]) => calls.filter((c) => c.method === 'GET' && c.path === '/pipelines/p-1');

  it('inspect_pipeline then propose_pipeline_edit on one id makes one GET', async () => {
    const calls: RecordedCall[] = [];
    const tools = turnTools(calls);
    const inspected = await tools.inspect_pipeline!.execute({ id: 'p-1' }, {}) as { pipeline?: { pipelineName?: string } };
    expect(inspected.pipeline?.pipelineName).toBe('app');
    const edit = await tools.propose_pipeline_edit!.execute({ id: 'p-1', changes: { description: 'new' } }, {}) as { changedFields?: string[] };
    expect(edit.changedFields).toEqual(['description']);
    expect(pipelineReads(calls)).toHaveLength(1);
  });

  it('two tool calls in the same step (run concurrently) make one GET', async () => {
    const calls: RecordedCall[] = [];
    const tools = turnTools(calls);
    const [inspected, edit] = await Promise.all([
      tools.inspect_pipeline!.execute({ id: 'p-1' }, {}) as Promise<{ pipeline?: { description?: unknown } }>,
      tools.propose_pipeline_edit!.execute({ id: 'p-1', changes: { description: 'new' } }, {}) as Promise<{ current?: { description?: unknown } }>,
    ]);
    expect(pipelineReads(calls)).toHaveLength(1);
    // Both saw the pipeline as the peer returned it.
    expect(inspected.pipeline?.description).toBe('d');
    expect(edit.current?.description).toBe('d');
  });

  it('a second turn reads again', async () => {
    const calls: RecordedCall[] = [];
    await turnTools(calls).inspect_pipeline!.execute({ id: 'p-1' }, {});
    await turnTools(calls).inspect_pipeline!.execute({ id: 'p-1' }, {});
    expect(pipelineReads(calls)).toHaveLength(2);
  });
});
