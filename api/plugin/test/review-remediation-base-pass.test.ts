// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The shared-base pass's lock and image hygiene: the rebuild lock is released
 * only by its holder (a lapsed lock taken over by another worker is left
 * alone), and a rebuilt base that fails its own smokeTest is discarded.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { describe, expect, it, jest } from '@jest/globals';
import type { PluginScanFinding } from '@pipeline-builder/api-core';

import { fixtureFinding } from './helpers/remediation-fixtures.js';
import { ensureSharedBaseRebuilt } from '../src/services/remediation/base-pass.js';
import { CANARY_FIXTURES } from '../src/services/remediation/canary.js';
import type { ImageRef, RemediationPorts } from '../src/services/remediation/ports.js';

const BASE = { key: 'plugin', image: 'plugin-base:26.10', dir: '_plugin-base', provides: '', smokeTest: 'bash --version' };
const DIGEST = `sha256:${'c'.repeat(64)}`;

/** A Redis double that runs the base pass's Lua scripts by what they do. */
function fakeRedis() {
  const store = new Map<string, string>();
  const zset = new Map<string, number>();
  return {
    store,
    zset,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, ...a: Array<string | number>) => { if (a.includes('NX') && store.has(k)) return null; store.set(k, v); return 'OK'; },
    eval: async (script: string, _n: number, k: string, ...a: Array<string | number>) => {
      if (script.includes('ZREMRANGEBYSCORE')) { zset.set(String(a[2]), 1); return 1; }
      if (script.includes("'DEL'")) { if (store.get(k) === a[0]) { store.delete(k); return 1; } return 0; }
      return store.get(k) === a[0] ? 1 : 0;
    },
    del: async (k: string) => { store.delete(k); },
    zrem: async (_k: string, m: string) => { zset.delete(m); },
    zadd: async () => 1,
  };
}

function ports(over: Partial<RemediationPorts> = {}): RemediationPorts & { discarded: string[] } {
  const discarded: string[] = [];
  return {
    discarded,
    fetchSource: async () => 'missing',
    openSource: async () => { throw new Error('unused'); },
    contractOf: async () => null,
    build: async () => DIGEST,
    scan: async () => { throw new Error('unused'); },
    imageConfig: async () => ({ user: '', entrypoint: null, cmd: null, workingDir: '' }),
    layerIds: async () => [],
    imageUser: async () => '',
    smokeTest: async () => undefined,
    resolveDigest: async () => `sha256:${'e'.repeat(64)}`,
    runTool: async () => undefined,
    discardImage: async (ref: ImageRef) => { discarded.push(ref.digest); },
    imageReference: (ref: ImageRef) => `reg:5000/system/${ref.name}@${ref.digest}`,
    ensureSharedBase: async () => null,
    ...over,
  };
}

const finding = (): PluginScanFinding => fixtureFinding(CANARY_FIXTURES.find((f) => f.type === 'deb')!);

describe('the shared-base rebuild lock', () => {
  it('is released only while this worker still holds it (a lapsed lock another worker took is left alone)', async () => {
    const redis = fakeRedis();
    const f = finding();
    const p = ports({
      build: jest.fn(async () => {
        // The rebuild outlasts the lock; another dependant takes it over.
        for (const k of redis.store.keys()) if (k.endsWith(':lock')) redis.store.set(k, 'another-worker');
        return DIGEST;
      }),
    });
    const ref = await ensureSharedBaseRebuilt(BASE, [f], p, { redis, sleep: async () => undefined });
    expect(ref).toBe(`reg:5000/system/plugin-base@${DIGEST}`);
    const lock = [...redis.store.entries()].find(([k]) => k.endsWith(':lock'));
    expect(lock?.[1]).toBe('another-worker');
    expect(redis.zset.size).toBe(0);
  });

  it('is released by its holder once the rebuild is done', async () => {
    const redis = fakeRedis();
    await ensureSharedBaseRebuilt(BASE, [finding()], ports(), { redis, sleep: async () => undefined });
    expect([...redis.store.keys()].some((k) => k.endsWith(':lock'))).toBe(false);
  });
});

describe('the rebuilt base image', () => {
  it('REGRESSION: keeps the user the base declares, so dependants do not build (or end) as root', async () => {
    let dockerfile = '';
    const p = ports({
      imageUser: async (ref) => { expect(ref).toBe(BASE.image); return '1000:1000'; },
      build: async (b) => { dockerfile = readFileSync(join(b.contextDir, 'Dockerfile'), 'utf8'); return DIGEST; },
    });
    expect(await ensureSharedBaseRebuilt(BASE, [finding()], p, { redis: fakeRedis(), sleep: async () => undefined })).not.toBeNull();
    expect(dockerfile.trim().split('\n').at(-1)).toBe('USER 1000:1000');
  });
});

describe('a rebuilt base that fails its smokeTest', () => {
  it('is discarded, and dependants build without it', async () => {
    const redis = fakeRedis();
    const p = ports({ smokeTest: async () => { throw new Error('smoke'); } });
    expect(await ensureSharedBaseRebuilt(BASE, [finding()], p, { redis, sleep: async () => undefined })).toBeNull();
    expect(p.discarded).toEqual([DIGEST]);
    expect([...redis.store.entries()].find(([k]) => k.endsWith(':done'))?.[1]).toBe('failed');
  });
});
