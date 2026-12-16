// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { drainPendingIntents } from '../src/commands/register.js';
import {
  PENDING_INTENT_MAX_AGE_MS,
  clearPendingIntent,
  partitionPendingIntents,
  readPendingIntents,
  writePendingIntent,
  type PendingIntent,
} from '../src/utils/registry.js';

const SCOPE = { platformBaseUrl: 'https://pb.example.com', orgId: 'org-1' };
const payload = (pipelineId: string) => ({ pipelineId, region: 'us-east-1', pipelineName: 'n', stackName: 's' });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pb-intents-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('pending registration intents are scoped', () => {
  it('records the platform, org and creation time beside the payload', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const path = await writePendingIntent(payload('p-1'), SCOPE, { dir, now });
    const stored = JSON.parse(readFileSync(path, 'utf8')) as PendingIntent;
    expect(stored).toEqual({ ...SCOPE, createdAt: now.toISOString(), payload: payload('p-1') });
    expect(await readPendingIntents(dir)).toEqual([stored]);
  });

  it('skips a file that is not a scoped intent', async () => {
    writeFileSync(join(dir, 'p-9.json'), JSON.stringify(payload('p-9')));
    await writePendingIntent(payload('p-1'), SCOPE, { dir });
    expect((await readPendingIntents(dir)).map((i) => i.payload.pipelineId)).toEqual(['p-1']);
  });

  it('skips an intent whose pipeline id is not its file name, so a drain never deletes another file', async () => {
    const intent = { ...SCOPE, createdAt: new Date().toISOString(), payload: payload('../victim') };
    writeFileSync(join(dir, 'p-2.json'), JSON.stringify(intent));
    writeFileSync(join(dir, 'p-3.json'), JSON.stringify({ ...intent, payload: payload('p-other') }));
    expect(await readPendingIntents(dir)).toEqual([]);
  });

  it('sorts intents into this platform and org, another one, and expired', () => {
    const now = new Date('2026-12-15T00:00:00Z');
    const fresh = now.toISOString();
    const old = new Date(now.getTime() - PENDING_INTENT_MAX_AGE_MS - 1).toISOString();
    const intents: PendingIntent[] = [
      { ...SCOPE, platformBaseUrl: 'https://PB.example.com/', createdAt: fresh, payload: payload('mine') },
      { ...SCOPE, orgId: 'org-2', createdAt: fresh, payload: payload('other-org') },
      { ...SCOPE, platformBaseUrl: 'https://other.example.com', createdAt: fresh, payload: payload('other-platform') },
      { ...SCOPE, createdAt: old, payload: payload('expired') },
    ];
    const sorted = partitionPendingIntents(intents, SCOPE, now);
    expect(sorted.drain.map((i) => i.payload.pipelineId)).toEqual(['mine']);
    expect(sorted.elsewhere.map((i) => i.payload.pipelineId)).toEqual(['other-org', 'other-platform']);
    expect(sorted.expired.map((i) => i.payload.pipelineId)).toEqual(['expired']);
  });
});

describe('drainPendingIntents', () => {
  const notFound = Object.assign(new Error('Not found'), { response: { status: 404 } });

  it('drains only matching intents, drops one whose pipeline is gone, and fails on nothing else', async () => {
    await writePendingIntent(payload('ok'), SCOPE, { dir });
    await writePendingIntent(payload('gone'), SCOPE, { dir });
    await writePendingIntent(payload('elsewhere'), { ...SCOPE, orgId: 'org-2' }, { dir });
    await writePendingIntent(payload('stale'), SCOPE, { dir, now: new Date(Date.now() - PENDING_INTENT_MAX_AGE_MS - 60_000) });
    const post = jest.fn(async (_url: string, body: unknown) => {
      if ((body as { pipelineId: string }).pipelineId === 'gone') throw notFound;
      return { data: {} };
    });
    const warnings: string[] = [];
    const result = await drainPendingIntents({
      post,
      pipelineUrl: '/api/pipelines',
      scope: SCOPE,
      dir,
      warn: (m) => warnings.push(m),
    });
    expect(post.mock.calls.map((c) => (c[1] as { pipelineId: string }).pipelineId).sort()).toEqual(['gone', 'ok']);
    expect(result).toEqual({ drained: ['ok'], failed: [], dropped: ['gone'], elsewhere: ['elsewhere'], expired: ['stale'] });
    expect((await readPendingIntents(dir)).map((i) => i.payload.pipelineId).sort()).toEqual(['elsewhere', 'stale']);
    expect(warnings.join('\n')).toMatch(/gone.*no longer exists/);
    expect(warnings.join('\n')).toMatch(/stale.*older than 30 days/);
  });

  it('keeps an intent whose POST fails for another reason, and reports it failed', async () => {
    await writePendingIntent(payload('down'), SCOPE, { dir });
    const post = jest.fn(async () => {
      throw Object.assign(new Error('Bad gateway'), { response: { status: 502 } });
    });
    const result = await drainPendingIntents({ post, pipelineUrl: '/api/pipelines', scope: SCOPE, dir, warn: () => undefined });
    expect(result.failed).toEqual(['down']);
    expect(await readPendingIntents(dir)).toHaveLength(1);
  });

  it('--discard removes one intent', async () => {
    await writePendingIntent(payload('p-1'), SCOPE, { dir });
    await clearPendingIntent('p-1', dir);
    expect(await readPendingIntents(dir)).toEqual([]);
  });
});
