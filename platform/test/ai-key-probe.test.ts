// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `probeAIKey`: one minimal call per provider that proves a key works (C1, the
 * org AI key test). What matters: the right endpoint and auth header per provider,
 * a bounded wait, a refusal read as a BAD KEY and an outage read as UNAVAILABLE,
 * and no response body or key ever in a message.
 */

import { jest, describe, it, expect } from '@jest/globals';

const { probeAIKey, AI_KEY_PROBE_TIMEOUT_MS } = await import('../src/services/ai-key-probe.js');

type Call = { url: string; init: RequestInit };
function stub(status: number, body: unknown = {}) {
  const calls: Call[] = [];
  const fetchImpl = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const KEY = 'sk-' + 'k'.repeat(30);
const BEDROCK_KEY = 'ABSK' + 'Qm'.repeat(30);

describe('probeAIKey', () => {
  it('bounds the wait at 10s or less', () => {
    expect(AI_KEY_PROBE_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it.each([
    ['anthropic', 'claude-haiku-5-5', 'https://api.anthropic.com/v1/models/claude-haiku-5-5', 'x-api-key', KEY],
    ['openai', 'gpt-5.6-luna', 'https://api.openai.com/v1/models/gpt-5.6-luna', 'authorization', `Bearer ${KEY}`],
    ['google', 'gemini-3.7-flash', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.7-flash', 'x-goog-api-key', KEY],
    ['xai', 'grok-4.6', 'https://api.x.ai/v1/models/grok-4.6', 'authorization', `Bearer ${KEY}`],
  ])('%s: reads the model with the key, and answers ok', async (provider, model, url, header, value) => {
    const { calls, fetchImpl } = stub(200, { id: model });
    expect(await probeAIKey({ provider, apiKey: KEY, model }, fetchImpl)).toEqual({ ok: true, model });
    expect(calls[0]!.url).toBe(url);
    expect((calls[0]!.init.headers as Record<string, string>)[header]).toBe(value);
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('Amazon Bedrock: one 1-token Converse on the region\'s inference profile, with the key as a bearer token', async () => {
    const { calls, fetchImpl } = stub(200, { output: {} });
    const result = await probeAIKey({ provider: 'amazon-bedrock', apiKey: BEDROCK_KEY, region: 'eu-west-1', model: 'anthropic.claude-haiku-5-5' }, fetchImpl);
    expect(result).toEqual({ ok: true, model: 'anthropic.claude-haiku-5-5' });
    expect(calls[0]!.url).toBe(`https://bedrock-runtime.eu-west-1.amazonaws.com/model/${encodeURIComponent('eu.anthropic.claude-haiku-5-5')}/converse`);
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${BEDROCK_KEY}`);
    expect(JSON.parse(String(calls[0]!.init.body)).inferenceConfig).toEqual({ maxTokens: 1 });
  });

  it('reads 401/403 (and Google\'s 400) as a bad key, 404 as a model the key cannot use', async () => {
    for (const status of [401, 403]) {
      expect(await probeAIKey({ provider: 'openai', apiKey: KEY, model: 'gpt-5.6-luna' }, stub(status).fetchImpl))
        .toMatchObject({ ok: false, kind: 'invalid' });
    }
    expect(await probeAIKey({ provider: 'google', apiKey: KEY, model: 'gemini-3.7-flash' }, stub(400, { error: { status: 'INVALID_ARGUMENT' } }).fetchImpl))
      .toMatchObject({ ok: false, kind: 'invalid' });
    const missing = await probeAIKey({ provider: 'anthropic', apiKey: KEY, model: 'claude-opus-5-5' }, stub(404).fetchImpl);
    expect(missing).toMatchObject({ ok: false, kind: 'invalid' });
    expect((missing as { message: string }).message).toContain('claude-opus-5-5');
  });

  it('reads throttling, a provider error and a network failure or timeout as unavailable', async () => {
    for (const status of [429, 500, 503]) {
      expect(await probeAIKey({ provider: 'xai', apiKey: KEY, model: 'grok-4.6' }, stub(status).fetchImpl))
        .toMatchObject({ ok: false, kind: 'unavailable' });
    }
    const failing = (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as unknown as typeof fetch;
    expect(await probeAIKey({ provider: 'xai', apiKey: KEY, model: 'grok-4.6' }, failing)).toMatchObject({ ok: false, kind: 'unavailable' });
  });

  it('never puts the key or the provider\'s body in a message', async () => {
    const result = await probeAIKey({ provider: 'openai', apiKey: KEY, model: 'gpt-5.6-luna' }, stub(401, { error: `bad key ${KEY}` }).fetchImpl);
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(JSON.stringify(result)).not.toContain('bad key');
  });
});
