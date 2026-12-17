// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The shared read helpers every Ask tool uses (rules R2, R3, R6):
 *  - settleRead: a failed read is a STRUCTURED `unavailable` (kind from the
 *    peer's status + ErrorCode), never a throw and never a peer URL or stack;
 *  - asUntrusted: someone else's text, masked then capped with a CUT marker;
 *  - pickFields: an allowlist shaper — a record is never passed through.
 */

import { describe, it, expect } from '@jest/globals';

const { settleRead, asUntrusted, pickFields } = await import('../src/services/tool-helpers.js');
const { DownstreamError, PeerTransportError } = await import('../src/services/downstream-error.js');

const fail = (err: unknown) => settleRead(async () => { throw err; });

describe('settleRead', () => {
  it('passes a value through', async () => {
    await expect(settleRead(async () => 42)).resolves.toEqual({ ok: true, value: 42 });
  });

  it('403 with a named permission → forbidden + that permission', async () => {
    const r = await fail(new DownstreamError('GET /audit -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'audit:read' }));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'forbidden', permission: 'audit:read' } });
  });

  it('403 without a permission is still forbidden (no invented permission)', async () => {
    const r = await fail(new DownstreamError('GET /x -> 403', 403, 'INSUFFICIENT_PERMISSIONS'));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'forbidden' } });
    expect((r as unknown as { unavailable: Record<string, unknown> }).unavailable.permission).toBeUndefined();
  });

  it('403 naming a plan feature → plan + feature', async () => {
    const r = await fail(new DownstreamError('GET /reports/x -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { feature: 'advanced_reporting' }));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'plan', feature: 'advanced_reporting' } });
  });

  it('a plan ErrorCode → plan', async () => {
    const r = await fail(new DownstreamError('POST /x -> 403', 403, 'VERIFIED_PLAN_REQUIRED'));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'plan' } });
  });

  it.each(['AI_DISABLED', 'ASK_DISABLED', 'PLUGIN_PUBLISHING_DISABLED', 'PLATFORM_MODEL_SCHEDULED_OFF'])('%s → disabled', async (code) => {
    const r = await fail(new DownstreamError('GET /x -> 503', code === 'AI_DISABLED' ? 403 : 503, code));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'disabled' } });
  });

  it('401 → signed_out (the caller\'s session was rejected), never forbidden', async () => {
    const r = await fail(new DownstreamError('GET /x -> 401', 401));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'signed_out', message: expect.stringMatching(/sign in again/) } });
  });

  it('404 → not_found', async () => {
    const r = await fail(new DownstreamError('GET /plugins/p -> 404', 404));
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'not_found' } });
  });

  it('429 → rate_limited with retryAfterSec; never retried here', async () => {
    let calls = 0;
    const r = await settleRead(async () => { calls++; throw new DownstreamError('GET /x -> 429', 429, 'RATE_LIMIT_EXCEEDED', { retryAfterSec: 30 }); });
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'rate_limited', retryAfterSec: 30 } });
    expect(calls).toBe(1);
  });

  it.each([
    ['transport unreachable', new PeerTransportError('GET /x -> unreachable', 'unreachable')],
    ['transport timeout', new PeerTransportError('GET /x -> timeout', 'timeout')],
    ['raw ECONNREFUSED', Object.assign(new Error('connect ECONNREFUSED 10.0.3.7:3000'), { code: 'ECONNREFUSED' })],
    ['a TimeoutError', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })],
    ['503 SERVICE_UNAVAILABLE', new DownstreamError('GET /billing/usage -> 503', 503, 'SERVICE_UNAVAILABLE')],
    ['502', new DownstreamError('GET /x -> 502', 502)],
  ])('%s → unreachable', async (_n, err) => {
    const r = await fail(err);
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'unreachable' } });
  });

  it.each([
    ['500', new DownstreamError('GET /x -> 500', 500)],
    ['a plain Error', new Error('boom at /srv/app/index.js:12')],
    ['a non-Error', 'string thrown'],
    ['an oversize body', new PeerTransportError('GET /x -> response too large', 'too_large')],
  ])('%s → error', async (_n, err) => {
    const r = await fail(err);
    expect(r).toMatchObject({ ok: false, unavailable: { kind: 'error' } });
  });

  it('never leaks a peer URL, host, path or stack into the unavailable', async () => {
    for (const err of [
      new Error('connect ECONNREFUSED 10.0.3.7:3000 at http://pipeline:3000/pipelines'),
      new DownstreamError('GET /pipelines/secret-id -> 500', 500),
      Object.assign(new Error('x'), { stack: 'Error: x\n    at /srv/app/index.js:12:3' }),
    ]) {
      const text = JSON.stringify(await fail(err));
      expect(text).not.toMatch(/10\.0\.3\.7|http:|\/pipelines|index\.js|ECONNREFUSED|stack/);
    }
  });

  it('unavailable carries only the documented keys', async () => {
    const r = await fail(new DownstreamError('GET /x -> 429', 429, 'RATE_LIMIT_EXCEEDED', { retryAfterSec: 5, reason: 'whatever', resetAt: '2026-01-01T00:00:00Z' }));
    const keys = Object.keys((r as { unavailable: object }).unavailable).sort();
    for (const k of keys) expect(['feature', 'kind', 'message', 'permission', 'retryAfterSec']).toContain(k);
  });
});

describe('asUntrusted', () => {
  it('null/undefined → null', () => {
    expect(asUntrusted(null, 10)).toBeNull();
    expect(asUntrusted(undefined, 10)).toBeNull();
  });

  it('short text comes back unchanged', () => {
    expect(asUntrusted('hello', 100)).toBe('hello');
  });

  it('masks a secret BEFORE capping (so a cut cannot leave a matchable prefix behind)', () => {
    const secret = 'x'.repeat(24);
    const out = asUntrusted(`run with password=${secret} please`, 1000)!;
    expect(out).not.toContain(secret);
  });

  it('caps at `cap` characters with a CUT marker naming how much was cut', () => {
    const out = asUntrusted('a'.repeat(250), 100)!;
    expect(out.startsWith('a'.repeat(100))).toBe(true);
    expect(out).toContain('[CUT: 150 more characters]');
  });

  it('serialises a non-string', () => {
    expect(asUntrusted({ a: 1 }, 100)).toBe('{"a":1}');
  });
});

describe('pickFields', () => {
  it('copies only the allowlisted fields that exist', () => {
    expect(pickFields({ id: 'p', name: 'n', sourceKey: 'k', readmeHtml: '<b>' }, ['id', 'name', 'version'])).toEqual({ id: 'p', name: 'n' });
  });

  it('a non-record is {}', () => {
    expect(pickFields(null, ['id'])).toEqual({});
    expect(pickFields(['id'], ['0'])).toEqual({});
    expect(pickFields('id', ['id'])).toEqual({});
  });

  it('never reads the prototype', () => {
    expect(pickFields({}, ['constructor', 'toString'])).toEqual({});
  });
});
