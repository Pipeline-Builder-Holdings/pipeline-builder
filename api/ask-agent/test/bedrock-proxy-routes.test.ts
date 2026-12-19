// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ask-agent's internal Bedrock proxy, through the REAL mount and app options:
 * plugin on aws/ec2 and message (every target) have no Bedrock grant, so their
 * Platform model calls come here with their own service tokens. Only plugin
 * and message are admitted, only
 * `converse` / `converse-stream` on a profile ask-agent itself offers, the
 * body is forwarded byte for byte (capped), the caller's token never leaves,
 * the call is SigV4-signed with ask-agent's credential through ai-core's
 * `platformBedrockSignedFetch` (the AWS SDK's signer and credential chain),
 * and the response streams back unchanged.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import { type AnyFn, installTestJwks, signTestUserToken, stubModule, testUserIdentityClaims } from '@pipeline-builder/api-core/testing';

process.env.JWT_SECRET ||= 'bedrock-proxy-test-secret';
delete process.env.REDIS_URL;
delete process.env.REDIS_SENTINELS;
process.env.AWS_REGION = 'us-east-1';
// The server-wide request deadline, short so a Converse call outliving it is observable.
process.env.REQUEST_TIMEOUT_MS = '300';

// The REAL signer (loaded before ai-core is stubbed), watched so the route is seen to use it.
const { platformBedrockSignedFetch: realSignedFetch } = await import('@pipeline-builder/ai-core');
// A plain record, not a jest.fn: the suite clears mock calls between tests, and the
// route builds its signer once for the whole app.
const signerBuilds: Parameters<typeof realSignedFetch>[] = [];
const signedFetch: typeof realSignedFetch = (...args) => {
  signerBuilds.push(args);
  return realSignedFetch(...args);
};

const PROFILE = 'us.anthropic.claude-sonnet-5-5';
const providers = jest.fn<AnyFn>(() => [{ id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [{ id: PROFILE, name: 'Sonnet' }] }]);
/** The Platform model's window as ask-agent reads it (ai-core's suite covers the arithmetic). */
const scheduledOff = jest.fn<AnyFn>(() => null);
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  // Where ask-agent mounts the Bedrock proxy (app-routes reads it at mount).
  BEDROCK_PROXY_PREFIX: '/internal/bedrock',
  getAvailableProviders: providers,
  platformBedrockProfiles: jest.fn(() => [PROFILE]),
  platformBedrockSignedFetch: signedFetch,
  platformModelScheduledOff: (...a: unknown[]) => scheduledOff(...a),
  // The region ai-core resolved (AWS_REGION, else AWS_DEFAULT_REGION).
  platformBedrockRegion: () => process.env.AWS_REGION ?? '',
  AI_REQUEST_TIMEOUT_MS: 120_000,
  AI_ROUTE_TIMEOUT_MS: 135_000,
}));

const jwks = installTestJwks();
const { createApp } = await import('@pipeline-builder/api-server');
const { getServiceAuthHeader } = await import('@pipeline-builder/api-core');
const { mountRoutes, askAgentAppOptions } = await import('../src/app-routes.js');
const { BEDROCK_PROXY_MAX_BODY_BYTES } = await import('../src/routes/bedrock-proxy.js');

const KEY_ID = 'ASIA' + 'X'.repeat(16);
const upstream = jest.fn<(url: string, init: RequestInit) => Promise<Response>>();
let credentialFails = false;
let server: Server;
let base: string;

beforeAll(async () => {
  const { app } = createApp({ ...askAgentAppOptions, enableOpenApi: false });
  mountRoutes(app, {
    quotaService: {} as never,
    bedrockProxy: {
      credentials: async () => {
        if (credentialFails) throw new Error('Could not load credentials from any providers');
        return { accessKeyId: KEY_ID, secretAccessKey: 's'.repeat(40), sessionToken: 't'.repeat(24) };
      },
      fetch: upstream as unknown as typeof fetch,
    },
  });
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/bedrock`;
});
afterAll(async () => { await new Promise((done) => server.close(done)); });
beforeEach(() => {
  scheduledOff.mockReturnValue(null);
  upstream.mockReset();
  upstream.mockResolvedValue(new Response('{"output":{}}', { status: 200, headers: { 'content-type': 'application/json', 'x-amzn-requestid': 'r-1' } }));
});

const as = (serviceName: string) => getServiceAuthHeader({ serviceName, role: 'member' });
const call = (path: string, init: { auth?: string; body?: string | Uint8Array; accept?: string } = {}) => fetch(`${base}${path}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(init.auth ? { authorization: init.auth } : {}),
    ...(init.accept ? { accept: init.accept } : {}),
  },
  body: init.body ?? '{"messages":[]}',
});
const converse = `/model/${encodeURIComponent(PROFILE)}/converse`;

describe('who may call it', () => {
  it('refuses an unauthenticated call with 401', async () => {
    expect((await call(converse)).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('admits message (offers sentiment on the Platform model) as well as plugin', async () => {
    upstream.mockImplementation(async () => new Response('{"output":{}}', { status: 200, headers: { 'content-type': 'application/json' } }));
    expect((await call(converse, { auth: as('message') })).status).toBe(200);
    expect((await call(converse, { auth: as('plugin') })).status).toBe(200);
  });

  it('refuses another internal service with 403: plugin and message are the only callers', async () => {
    expect((await call(converse, { auth: as('compliance') })).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses a user token with 403', async () => {
    const token = signTestUserToken({ ...testUserIdentityClaims(), sub: 'u-1', role: 'owner', organizationId: 'o-1' }, { key: jwks.primary });
    expect((await call(converse, { auth: `Bearer ${token}` })).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('what it forwards', () => {
  it('refuses a model off ask-agent\'s own Platform model profiles with 403', async () => {
    const res = await call(`/model/${encodeURIComponent('us.anthropic.claude-opus-5-5')}/converse`, { auth: as('plugin') });
    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses every profile while ask-agent does not serve platform-bedrock itself', async () => {
    providers.mockReturnValueOnce([]);
    expect((await call(converse, { auth: as('plugin') })).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('serves no other Bedrock operation', async () => {
    expect((await call(`/model/${encodeURIComponent(PROFILE)}/invoke`, { auth: as('plugin') })).status).toBe(404);
    expect((await call('/guardrail/x/version/1/apply', { auth: as('plugin') })).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses a body over the cap with 413', async () => {
    const res = await call(converse, { auth: as('plugin'), body: 'x'.repeat(BEDROCK_PROXY_MAX_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('forwards the exact body to bedrock-runtime in its region, SigV4-signed, without the caller\'s token', async () => {
    const body = '{"messages":[{"role":"user","content":[{"text":"hi"}]}],"inferenceConfig":{"maxTokens":5}}';
    const res = await call(converse, { auth: as('plugin'), body });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"output":{}}');
    expect(res.headers.get('x-amzn-requestid')).toBe('r-1');
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe(`https://bedrock-runtime.us-east-1.amazonaws.com/model/${encodeURIComponent(PROFILE)}/converse`);
    expect(init.method).toBe('POST');
    expect(Buffer.from(init.body as Uint8Array).toString('utf8')).toBe(body);
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toMatch(new RegExp(`^AWS4-HMAC-SHA256 Credential=${KEY_ID}/\\d{8}/us-east-1/bedrock/aws4_request, `));
    expect(headers.authorization).not.toMatch(/Bearer/);
    expect(headers['x-amz-security-token']).toBe('t'.repeat(24));
    expect(headers['content-type']).toBe('application/json');
    expect(headers.host).toBeUndefined();
  });

  it('signs with ai-core\'s platformBedrockSignedFetch for AWS_REGION and ask-agent\'s credential, built once', async () => {
    await call(converse, { auth: as('plugin') });
    await call(converse, { auth: as('plugin') });
    expect(signerBuilds).toHaveLength(1);
    expect(signerBuilds[0]![0]).toBe('us-east-1');
    expect(signerBuilds[0]![1]).toEqual(expect.objectContaining({ credentials: expect.any(Function), fetch: upstream }));
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('answers 502 when no AWS credential can be loaded, without calling Bedrock', async () => {
    credentialFails = true;
    try {
      expect((await call(converse, { auth: as('plugin') })).status).toBe(502);
    } finally {
      credentialFails = false;
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('streams converse-stream back byte for byte as it arrives', async () => {
    const frames = [Uint8Array.from([0, 0, 0, 42, 1, 2, 3]), Uint8Array.from([255, 254, 0, 7]), Uint8Array.from([9])];
    upstream.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      start(controller) { for (const f of frames) controller.enqueue(f); controller.close(); },
    }), { status: 200, headers: { 'content-type': 'application/vnd.amazon.eventstream' } }));
    const res = await call(`/model/${encodeURIComponent(PROFILE)}/converse-stream`, { auth: as('plugin'), accept: 'application/vnd.amazon.eventstream' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.amazon.eventstream');
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(Uint8Array.from(frames.flatMap((f) => [...f])));
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toMatch(/\/converse-stream$/);
    expect((init.headers as Record<string, string>).accept).toBe('application/vnd.amazon.eventstream');
  });

  it('passes a Bedrock error status and body through', async () => {
    upstream.mockResolvedValueOnce(new Response('{"message":"Too many tokens"}', { status: 429, headers: { 'content-type': 'application/json', 'x-amzn-errortype': 'ThrottlingException' } }));
    const res = await call(converse, { auth: as('plugin') });
    expect(res.status).toBe(429);
    expect(res.headers.get('x-amzn-errortype')).toBe('ThrottlingException');
    expect(await res.text()).toBe('{"message":"Too many tokens"}');
  });

  it('cancels the Bedrock call when its caller leaves, and logs no upstream failure for it', async () => {
    let upstreamSignal: AbortSignal | undefined;
    let sent!: () => void;
    const reached = new Promise<void>((done) => { sent = done; });
    upstream.mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
      upstreamSignal = init.signal ?? undefined;
      upstreamSignal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
      sent();
    }));
    const lines: string[] = [];
    const write = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      const caller = new AbortController();
      const pending = fetch(`${base}${converse}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': as('plugin') },
        body: '{"messages":[]}',
        signal: caller.signal,
      }).catch(() => undefined);
      await reached;
      caller.abort();
      await pending;
      await new Promise((done) => setTimeout(done, 50));
    } finally {
      write.mockRestore();
    }
    expect(upstreamSignal?.aborted).toBe(true);
    expect(lines.join('')).not.toContain('could not reach Amazon Bedrock');
  });

  it('answers 502 when Bedrock cannot be reached', async () => {
    upstream.mockRejectedValueOnce(new Error('ECONNRESET'));
    expect((await call(converse, { auth: as('plugin') })).status).toBe(502);
  });
});

describe('long calls and the Platform model\'s window', () => {
  it('relays a non-streaming converse that outlives the server-wide request deadline (it runs on the AI budget)', async () => {
    upstream.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      setTimeout(() => resolve(new Response('{"output":{}}', { status: 200, headers: { 'content-type': 'application/json' } })), 700);
    }));
    const res = await call(converse, { auth: as('message') });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"output":{}}');
  });

  it('refuses outside the Platform model\'s window with 503 PLATFORM_MODEL_SCHEDULED_OFF, whatever the caller enforced', async () => {
    scheduledOff.mockReturnValue({ sentence: 'The platform model is off right now', providerRequired: 'x', resumesAt: '2026-12-16T12:45:00.000Z' });
    const res = await call(converse, { auth: as('plugin') });
    expect(res.status).toBe(503);
    const body = await res.json() as { code?: string; details?: { resumesAt?: string } };
    expect(body.code).toBe('PLATFORM_MODEL_SCHEDULED_OFF');
    expect(body.details?.resumesAt).toBe('2026-12-16T12:45:00.000Z');
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('what it reports about its own traffic', () => {
  const metrics = async () => (await fetch(`${base.replace(/\/internal\/bedrock$/, '')}/metrics`)).text();

  it('counts each relayed call by verified caller, operation and upstream status class, and times it', async () => {
    upstream.mockResolvedValueOnce(new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } }));
    await call(converse, { auth: as('message') });
    const text = await metrics();
    expect(text).toMatch(/bedrock_proxy_requests_total\{[^}]*caller="message"[^}]*operation="converse"[^}]*status_class="4xx"[^}]*\} 1/);
    expect(text).toMatch(/bedrock_proxy_duration_seconds_count\{[^}]*caller="message"[^}]*operation="converse"/);
  });

  it('counts its own refusal of a profile it does not offer (drift between services) as status_class="refused"', async () => {
    await call(`/model/${encodeURIComponent('us.anthropic.claude-opus-5-5')}/converse`, { auth: as('plugin') });
    expect(await metrics()).toMatch(/bedrock_proxy_requests_total\{[^}]*caller="plugin"[^}]*status_class="refused"/);
  });

  it('counts a call Bedrock could not be reached for as status_class="unreachable"', async () => {
    upstream.mockRejectedValueOnce(new Error('ECONNRESET'));
    await call(converse, { auth: as('plugin') });
    expect(await metrics()).toMatch(/bedrock_proxy_requests_total\{[^}]*caller="plugin"[^}]*status_class="unreachable"/);
  });

  it('counts a converse-stream that breaks after its 200 as status_class="stream_error", not 2xx', async () => {
    upstream.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([0, 0, 0, 9]));
        setTimeout(() => controller.error(new Error('connection reset by Bedrock')), 0);
      },
    }), { status: 200, headers: { 'content-type': 'application/vnd.amazon.eventstream' } }));
    const before = await metrics();
    const count = (text: string, cls: string) => Number(new RegExp(`bedrock_proxy_requests_total\\{[^}]*caller="plugin"[^}]*operation="converse-stream"[^}]*status_class="${cls}"[^}]*\\} (\\d+)`).exec(text)?.[1] ?? 0);
    // The stream breaks at once, so the client may see it as a rejected fetch
    // (the socket closed before it read the headers) or as a failed body read.
    // Either way only the proxy's own count matters here.
    const res = await call(`/model/${encodeURIComponent(PROFILE)}/converse-stream`, { auth: as('plugin') }).catch(() => undefined);
    await res?.arrayBuffer().catch(() => undefined);
    await new Promise((done) => setTimeout(done, 50));
    const after = await metrics();
    expect(count(after, 'stream_error') - count(before, 'stream_error')).toBe(1);
    expect(count(after, '2xx') - count(before, '2xx')).toBe(0);
  });

  it('times a stream to its end, not to Bedrock\'s headers', async () => {
    upstream.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1]));
        setTimeout(() => { controller.enqueue(Uint8Array.from([2])); controller.close(); }, 400);
      },
    }), { status: 200, headers: { 'content-type': 'application/vnd.amazon.eventstream' } }));
    const sum = (text: string) => Number(/bedrock_proxy_duration_seconds_sum\{[^}]*caller="message"[^}]*operation="converse-stream"[^}]*\} ([\d.e-]+)/.exec(text)?.[1] ?? 0);
    const before = sum(await metrics());
    const res = await call(`/model/${encodeURIComponent(PROFILE)}/converse-stream`, { auth: as('message') });
    await res.arrayBuffer();
    await new Promise((done) => setTimeout(done, 20));
    expect(sum(await metrics()) - before).toBeGreaterThanOrEqual(0.35);
  });
});

describe('a per-caller cap on calls in flight', () => {
  const metrics = async () => (await fetch(`${base.replace(/\/internal\/bedrock$/, '')}/metrics`)).text();

  it('answers the 17th concurrent call of one caller 429 with Retry-After: 1, counted "capped", while another caller still relays', async () => {
    const releases: Array<() => void> = [];
    upstream.mockImplementation(() => new Promise<Response>((resolve) => {
      releases.push(() => resolve(new Response('{"output":{}}', { status: 200, headers: { 'content-type': 'application/json' } })));
    }));
    const held = Array.from({ length: 16 }, () => call(converse, { auth: as('message') }));
    while (releases.length < 16) await new Promise((done) => setTimeout(done, 5));
    const refused = await call(converse, { auth: as('message') });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('1');
    expect(((await refused.json()) as { code?: string }).code).toBe('RATE_LIMIT_EXCEEDED');
    expect(upstream).toHaveBeenCalledTimes(16);
    // plugin has its own budget.
    const other = call(converse, { auth: as('plugin') });
    while (releases.length < 17) await new Promise((done) => setTimeout(done, 5));
    for (const release of releases) release();
    expect((await other).status).toBe(200);
    for (const r of await Promise.all(held)) expect(r.status).toBe(200);
    expect(await metrics()).toMatch(/bedrock_proxy_requests_total\{[^}]*caller="message"[^}]*status_class="capped"[^}]*\} 1/);
    // The slots are given back once the calls end.
    upstream.mockResolvedValue(new Response('{"output":{}}', { status: 200, headers: { 'content-type': 'application/json' } }));
    expect((await call(converse, { auth: as('message') })).status).toBe(200);
  });

  it('reports the calls in flight on ask_inflight_requests{kind="bedrock-proxy"}', async () => {
    let release!: () => void;
    upstream.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      release = () => resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    }));
    const pending = call(converse, { auth: as('plugin') });
    while (!release) await new Promise((done) => setTimeout(done, 5));
    expect(await metrics()).toMatch(/ask_inflight_requests\{[^}]*kind="bedrock-proxy"[^}]*\} 1/);
    release();
    await (await pending).text();
    await new Promise((done) => setTimeout(done, 20));
    expect(await metrics()).toMatch(/ask_inflight_requests\{[^}]*kind="bedrock-proxy"[^}]*\} 0/);
  });
});
