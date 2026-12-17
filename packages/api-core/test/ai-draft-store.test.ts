// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Draft ids for AI-generated drafts: issued per draft, bound to org + user +
 * feature, redeemable exactly once, for about an hour.
 */

import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { makeFakeRedis } from './helpers/fake-redis.js';
import { realRedisUrl, redisSuite } from './helpers/redis-gate.js';
import {
  _setAiDraftStoreForTests,
  createEnvAiDraftStore,
  createMemoryAiDraftStore,
  createRedisAiDraftStore,
  getAiDraftStore,
  issueAiDraftId,
  type AiDraftRef,
  type AiDraftStore,
  type AiDraftStoreConfig,
} from '../src/services/ai-draft-store.js';
import { AI_DRAFT_FEATURES, AI_DRAFT_ID_PATTERN, AI_DRAFT_ID_TTL_MS, AI_DRAFT_OUTCOMES } from '../src/types/ai-catalog.js';

const stores: AiDraftStore[] = [];
afterEach(() => { while (stores.length) stores.pop()!.stop(); });

const REF: AiDraftRef = { orgId: 'org-a', userId: 'user-1', feature: 'pipeline-generate' };
const AGENT_REF: AiDraftRef = { ...REF, feature: 'agent' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function contract(name: string, make: (cfg?: AiDraftStoreConfig) => AiDraftStore | Promise<AiDraftStore>): void {
  describe(`AI draft store contract (${name})`, () => {
    const build = async (cfg?: AiDraftStoreConfig) => {
      const s = await make(cfg);
      stores.push(s);
      return s;
    };

    it('issues a well-formed id that redeems once, then answers used', async () => {
      const store = await build();
      const id = await store.issue(REF);
      expect(id).toMatch(AI_DRAFT_ID_PATTERN);
      expect((await store.redeem(id!, REF)).verdict).toBe('ok');
      expect((await store.redeem(id!, REF)).verdict).toBe('used');
    });

    it('refuses the id for another user or another org (and does not spend it)', async () => {
      const store = await build();
      const id = (await store.issue(REF))!;
      expect((await store.redeem(id, { ...REF, userId: 'user-2' })).verdict).toBe('invalid');
      expect((await store.redeem(id, { ...REF, orgId: 'org-b' })).verdict).toBe('invalid');
      expect((await store.redeem(id, REF)).verdict).toBe('ok');
    });

    it('refuses the id for a feature other than the one that produced it', async () => {
      const store = await build();
      const id = (await store.issue(REF))!;
      expect((await store.redeem(id, { ...REF, feature: 'agent' })).verdict).toBe('invalid');
      expect((await store.redeem(id, REF)).verdict).toBe('ok');
    });

    it('treats the org case-insensitively (services lower-case it differently)', async () => {
      const store = await build();
      const id = (await store.issue({ ...REF, orgId: 'ORG-A' }))!;
      expect((await store.redeem(id, REF)).verdict).toBe('ok');
    });

    it('refuses a forged or malformed id', async () => {
      const store = await build();
      await store.issue(REF);
      expect((await store.redeem('A'.repeat(32), REF)).verdict).toBe('invalid');
      expect((await store.redeem('not-a-draft-id', REF)).verdict).toBe('invalid');
      expect((await store.redeem('', REF)).verdict).toBe('invalid');
    });

    it('refuses an expired id', async () => {
      const store = await build({ ttlMs: 50 });
      const id = (await store.issue(REF))!;
      await sleep(80);
      expect((await store.redeem(id, REF)).verdict).toBe('invalid');
    });

    it('release gives a redeemed id back, redeemable once more (an outcome that could not be recorded)', async () => {
      const store = await build();
      const id = (await store.issue(REF))!;
      expect((await store.redeem(id, REF)).verdict).toBe('ok');
      await store.release(id, REF);
      expect((await store.redeem(id, REF)).verdict).toBe('ok');
      expect((await store.redeem(id, REF)).verdict).toBe('used');
    });

    it('release changes nothing for an unspent, unknown, foreign or expired id', async () => {
      const store = await build({ ttlMs: 50 });
      const id = (await store.issue(REF))!;
      await store.release(id, REF);
      await store.release('A'.repeat(32), REF);
      expect((await store.redeem(id, REF)).verdict).toBe('ok');
      await store.release(id, { ...REF, userId: 'user-2' });
      await store.release(id, { ...REF, feature: 'agent' });
      expect((await store.redeem(id, REF)).verdict).toBe('used');
      const late = (await store.issue(REF))!;
      expect((await store.redeem(late, REF)).verdict).toBe('ok');
      await sleep(80);
      await store.release(late, REF);
      expect((await store.redeem(late, REF)).verdict).toBe('invalid');
    });

    it('redeem answers the labels bound at issue, through a release and a second redeem', async () => {
      const store = await build();
      const ref: AiDraftRef = { ...AGENT_REF, kind: 'pipeline-edit', promptVersion: 'ask-agent@8' };
      const id = (await store.issue(ref))!;
      expect(await store.redeem(id, AGENT_REF)).toEqual({ verdict: 'ok', labels: { kind: 'pipeline-edit', promptVersion: 'ask-agent@8' } });
      expect(await store.redeem(id, AGENT_REF)).toEqual({ verdict: 'used' });
      await store.release(id, AGENT_REF);
      expect(await store.redeem(id, AGENT_REF)).toEqual({ verdict: 'ok', labels: { kind: 'pipeline-edit', promptVersion: 'ask-agent@8' } });
    });

    it('the labels come from the record: the redeemer\'s own claim is ignored', async () => {
      const store = await build();
      const id = (await store.issue({ ...AGENT_REF, kind: 'plugin', promptVersion: 'ask-agent@8' }))!;
      const claimed = { ...AGENT_REF, kind: 'report', promptVersion: 'ask-agent@1' } as AiDraftRef;
      expect(await store.redeem(id, claimed)).toEqual({ verdict: 'ok', labels: { kind: 'plugin', promptVersion: 'ask-agent@8' } });
    });

    it('a draft issued without labels redeems with none', async () => {
      const store = await build();
      const id = (await store.issue(REF))!;
      expect(await store.redeem(id, REF)).toEqual({ verdict: 'ok', labels: {} });
    });

    it('keeps the label sets bounded: an unknown kind, a kind on a non-agent draft, or another feature\'s prompt version is dropped', async () => {
      const store = await build();
      const odd = { ...AGENT_REF, kind: 'not-a-kind' as never, promptVersion: 'pipeline-generate@7' };
      const a = (await store.issue(odd))!;
      expect(await store.redeem(a, AGENT_REF)).toEqual({ verdict: 'ok', labels: {} });
      const b = (await store.issue({ ...REF, kind: 'pipeline', promptVersion: 'pipeline-generate@7' }))!;
      expect(await store.redeem(b, REF)).toEqual({ verdict: 'ok', labels: { promptVersion: 'pipeline-generate@7' } });
      const c = (await store.issue({ ...AGENT_REF, promptVersion: `ask-agent@8${'|'}x` }))!;
      expect(await store.redeem(c, AGENT_REF)).toEqual({ verdict: 'ok', labels: {} });
    });

    it('issues nothing for a caller with no user', async () => {
      const store = await build();
      expect(await store.issue({ ...REF, userId: '' })).toBeNull();
    });
  });
}

contract('memory', (cfg) => createMemoryAiDraftStore(cfg));
contract('redis (fake)', (cfg) => createRedisAiDraftStore(makeFakeRedis() as never, cfg));

describe('Redis AI draft store specifics', () => {
  it('stores the record under a key binding org + user, with the id TTL', async () => {
    const fake = makeFakeRedis();
    const store = createRedisAiDraftStore(fake as never);
    const before = Date.now();
    const id = (await store.issue({ orgId: 'Org:A', userId: 'u:1', feature: 'agent' }))!;
    const key = `ai-draft:${encodeURIComponent('org:a')}:${encodeURIComponent('u:1')}:${id}`;
    const rec = fake.strings.get(key);
    expect(rec?.value).toBe('agent||');
    expect(rec!.expiresAt - before).toBeGreaterThanOrEqual(AI_DRAFT_ID_TTL_MS - 1000);
  });

  it('stores the labels as feature|kind|prompt, and marks a redeem on the whole value', async () => {
    const fake = makeFakeRedis();
    const store = createRedisAiDraftStore(fake as never);
    const id = (await store.issue({ ...AGENT_REF, kind: 'report', promptVersion: 'ask-agent@8' }))!;
    const [rec] = [...fake.strings.values()];
    expect(rec?.value).toBe('agent|report|ask-agent@8');
    await store.redeem(id, AGENT_REF);
    expect(rec?.value).toBe('agent|report|ask-agent@8:spent');
    await store.release(id, AGENT_REF);
    expect(rec?.value).toBe('agent|report|ask-agent@8');
  });

  it('fails closed when Redis errors: issue returns null, redeem answers unavailable', async () => {
    const boom = async () => { throw new Error('ECONNREFUSED'); };
    const store = createRedisAiDraftStore({ set: boom, eval: boom });
    expect(await store.issue(REF)).toBeNull();
    expect((await store.redeem('A'.repeat(32), REF)).verdict).toBe('unavailable');
    // A release that cannot reach Redis never throws: the id just stays spent.
    await expect(store.release('A'.repeat(32), REF)).resolves.toBeUndefined();
  });
});

describe('process-wide store', () => {
  afterEach(() => _setAiDraftStoreForTests());

  it('builds the in-memory backend from an env without Redis, once', async () => {
    const saved = { url: process.env.REDIS_URL, sentinels: process.env.REDIS_SENTINELS };
    delete process.env.REDIS_URL;
    delete process.env.REDIS_SENTINELS;
    try {
      const env = createEnvAiDraftStore();
      stores.push(env);
      expect((await env.redeem((await env.issue(REF))!, REF)).verdict).toBe('ok');
      expect(getAiDraftStore()).toBe(getAiDraftStore());
      expect(getAiDraftStore().crossService).toBe(false);
    } finally {
      if (saved.url !== undefined) process.env.REDIS_URL = saved.url;
      if (saved.sentinels !== undefined) process.env.REDIS_SENTINELS = saved.sentinels;
    }
  });

  describe('issueAiDraftId on a process-local (in-memory) store', () => {
    const savedName = process.env.SERVICE_NAME;
    afterEach(() => {
      if (savedName === undefined) delete process.env.SERVICE_NAME;
      else process.env.SERVICE_NAME = savedName;
    });

    it('issues NO id from a service other than the redeemer (ask-agent could never verify it)', async () => {
      _setAiDraftStoreForTests(createMemoryAiDraftStore());
      for (const name of ['pipeline', 'plugin']) {
        process.env.SERVICE_NAME = name;
        expect(await issueAiDraftId(REF)).toBeUndefined();
        expect(await issueAiDraftId({ ...REF, feature: 'plugin-generate' })).toBeUndefined();
      }
    });

    it('issues a redeemable id inside the redeemer itself (the Ask agent\'s own drafts)', async () => {
      _setAiDraftStoreForTests(createMemoryAiDraftStore());
      process.env.SERVICE_NAME = 'ask-agent';
      const id = await issueAiDraftId({ ...REF, feature: 'agent' });
      expect(id).toMatch(AI_DRAFT_ID_PATTERN);
      expect((await getAiDraftStore().redeem(id!, { ...REF, feature: 'agent' })).verdict).toBe('ok');
    });

    it('a shared (Redis) store issues from every service', async () => {
      _setAiDraftStoreForTests(createRedisAiDraftStore(makeFakeRedis() as never));
      process.env.SERVICE_NAME = 'pipeline';
      const id = await issueAiDraftId(REF);
      expect(id).toMatch(AI_DRAFT_ID_PATTERN);
      expect((await getAiDraftStore().redeem(id!, REF)).verdict).toBe('ok');
    });
  });

  it('issueAiDraftId never throws: a failing store serves the draft without an id', async () => {
    _setAiDraftStoreForTests({ crossService: true, issue: async () => { throw new Error('boom'); }, redeem: async () => ({ verdict: 'unavailable' as const }), release: async () => undefined, stop: () => undefined });
    expect(await issueAiDraftId(REF)).toBeUndefined();
    _setAiDraftStoreForTests({ crossService: true, issue: async () => null, redeem: async () => ({ verdict: 'unavailable' as const }), release: async () => undefined, stop: () => undefined });
    expect(await issueAiDraftId(REF)).toBeUndefined();
  });

  it('the memory backend sweeps expired records on its timer', async () => {
    jest.useFakeTimers();
    try {
      const store = createMemoryAiDraftStore({ ttlMs: 1_000 });
      stores.push(store);
      const id = (await store.issue(REF))!;
      jest.advanceTimersByTime(2_500);
      expect((await store.redeem(id, REF)).verdict).toBe('invalid');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('AI draft catalog', () => {
  it('pins the two closed catalogs every service shares', () => {
    expect(AI_DRAFT_FEATURES).toEqual(['agent', 'pipeline-generate', 'plugin-generate']);
    expect(AI_DRAFT_OUTCOMES).toEqual(['accepted', 'edited_accepted', 'discarded']);
  });
});

/** Real-Redis check of the redeem script. Opt-in: API_CORE_TEST_REDIS_URL. */
const REAL_URL = realRedisUrl();
redisSuite()('Redis AI draft store (real Redis)', () => {
  const clients: Array<{ quit(): Promise<unknown> }> = [];
  afterEach(async () => { while (clients.length) await clients.pop()!.quit(); });

  it('single use, binding and expiry', async () => {
    const { Redis } = await import('ioredis');
    const client = new Redis(REAL_URL!);
    clients.push(client);
    const store = createRedisAiDraftStore(client as never, { ttlMs: 300 });
    const ref = { ...REF, orgId: `org-${Date.now()}-${Math.random()}` };
    const id = (await store.issue({ ...ref, kind: 'pipeline', promptVersion: 'pipeline-generate@7' }))!;
    expect((await store.redeem(id, { ...ref, userId: 'other' })).verdict).toBe('invalid');
    expect((await store.redeem(id, { ...ref, feature: 'agent' })).verdict).toBe('invalid');
    expect((await store.redeem(id, ref)).verdict).toBe('ok');
    expect((await store.redeem(id, ref)).verdict).toBe('used');
    await store.release(id, ref);
    // The Lua compares only the feature part; the labels survive the release.
    expect(await store.redeem(id, ref)).toEqual({ verdict: 'ok', labels: { promptVersion: 'pipeline-generate@7' } });
    const agentId = (await store.issue({ ...ref, feature: 'agent', kind: 'report', promptVersion: 'ask-agent@8' }))!;
    expect((await store.redeem(agentId, ref)).verdict).toBe('invalid');
    expect(await store.redeem(agentId, { ...ref, feature: 'agent' })).toEqual({ verdict: 'ok', labels: { kind: 'report', promptVersion: 'ask-agent@8' } });
    const late = (await store.issue(ref))!;
    await sleep(400);
    expect((await store.redeem(late, ref)).verdict).toBe('invalid');
  });
});
