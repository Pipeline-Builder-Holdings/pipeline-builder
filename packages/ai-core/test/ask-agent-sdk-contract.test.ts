// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `streamHowTo` against the REAL AI SDK (no `ai` mock): the other suite feeds
 * hand-written stream parts, which can drift from what `streamText().fullStream`
 * actually yields. Only the model is a stub, speaking the provider protocol.
 */

import { describe, expect, it } from '@jest/globals';
import type { LanguageModel } from 'ai';

import { streamHowTo, type AskStreamEvent } from '../src/ask-agent.js';
import { buildGroundingIndex } from '../src/grounding.js';

/** A provider model that streams `chunks` as one text block, then finishes. */
function streamingModel(chunks: string[], finishReason = 'stop'): LanguageModel {
  return {
    specificationVersion: 'v4',
    provider: 'test',
    modelId: 'test-model',
    supportedUrls: {},
    doGenerate: async () => { throw new Error('not used'); },
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: 'stream-start', warnings: [] });
          c.enqueue({ type: 'text-start', id: 't' });
          for (const delta of chunks) c.enqueue({ type: 'text-delta', id: 't', delta });
          c.enqueue({ type: 'text-end', id: 't' });
          c.enqueue({
            type: 'finish',
            finishReason: { unified: finishReason, raw: finishReason },
            usage: { inputTokens: { total: 12 }, outputTokens: { total: 3 } },
          });
          c.close();
        },
      }),
    }),
  } as unknown as LanguageModel;
}

async function collect(events: AsyncIterable<AskStreamEvent>): Promise<AskStreamEvent[]> {
  const out: AskStreamEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe('streamHowTo on the real SDK stream', () => {
  const index = buildGroundingIndex([{ id: 'a.md#x', title: 'X', text: 'how to deploy a pipeline' }]);

  it('yields the answer text the model streamed', async () => {
    const { events } = streamHowTo({ model: streamingModel(['grounded ', 'answer']), query: 'deploy', index });
    const out = await collect(events);
    expect(out.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('grounded answer');
    expect(out[0]).toEqual({ type: 'provider-responded' });
  });

  it('reports the usage and why the call finished', async () => {
    const { events } = streamHowTo({ model: streamingModel(['cut'], 'length'), query: 'deploy', index });
    const usage = (await collect(events)).find((e) => e.type === 'usage') as { usage?: { inputTokens?: number; outputTokens?: number }; finishReason?: string };
    expect(usage.finishReason).toBe('length');
    expect(usage.usage).toMatchObject({ inputTokens: 12, outputTokens: 3 });
  });
});
