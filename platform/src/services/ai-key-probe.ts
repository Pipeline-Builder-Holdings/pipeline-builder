// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Prove that a BYOK key works with ONE minimal provider call, for
 * `POST /organization/ai-config/test` (controllers/org-ai-key-test.ts).
 *
 *  - Anthropic, OpenAI, Google, xAI: read the model (`GET …/models/<model>`). No
 *    tokens are spent, and it proves both the key and the key's access to the
 *    model.
 *  - Amazon Bedrock: a long-term Bedrock API key only authorizes the runtime, so
 *    one Converse call capped at 1 output token on the region's inference profile
 *    (the same profile the model factory uses).
 *
 * The wait is bounded by {@link AI_KEY_PROBE_TIMEOUT_MS}. The answer is
 * classified, never echoed: no provider body and no key ever reach a message or a
 * log line. Hosts are fixed per provider; nothing caller-supplied forms a URL
 * except the model and region, which the controller checks against the catalog.
 */

import { AMAZON_BEDROCK_PROVIDER_ID, bedrockProfileFor } from '@pipeline-builder/api-core';

/** One probe's wall-clock bound (the contract allows at most 10s). */
export const AI_KEY_PROBE_TIMEOUT_MS = 8_000;

export interface AIKeyProbeInput {
  provider: string;
  apiKey: string;
  model: string;
  /** Amazon Bedrock only. */
  region?: string;
}

export type AIKeyProbeResult =
  | { ok: true; model: string }
  /** `invalid`: the provider refused the key (or the key cannot use the model). `unavailable`: unreachable, throttled or failing. */
  | { ok: false; kind: 'invalid' | 'unavailable'; message: string; status?: number };

interface ProbeRequest { url: string; init: RequestInit }

function requestFor({ provider, apiKey, model, region }: AIKeyProbeInput): ProbeRequest {
  const m = encodeURIComponent(model);
  switch (provider) {
    case 'anthropic':
      return { url: `https://api.anthropic.com/v1/models/${m}`, init: { method: 'GET', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } } };
    case 'openai':
      return { url: `https://api.openai.com/v1/models/${m}`, init: { method: 'GET', headers: { authorization: `Bearer ${apiKey}` } } };
    case 'google':
      return { url: `https://generativelanguage.googleapis.com/v1beta/models/${m}`, init: { method: 'GET', headers: { 'x-goog-api-key': apiKey } } };
    case 'xai':
      return { url: `https://api.x.ai/v1/models/${m}`, init: { method: 'GET', headers: { authorization: `Bearer ${apiKey}` } } };
    case AMAZON_BEDROCK_PROVIDER_ID: {
      const profile = region ? bedrockProfileFor(model, region) : undefined;
      if (!region || !profile) throw new Error(`No inference profile for ${model} in ${region ?? 'no region'}`);
      return {
        url: `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(profile)}/converse`,
        init: {
          method: 'POST',
          headers: { 'authorization': `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ messages: [{ role: 'user', content: [{ text: 'ping' }] }], inferenceConfig: { maxTokens: 1 } }),
        },
      };
    }
    default:
      throw new Error(`Unknown provider ${provider}`);
  }
}

/** Run the probe. Never throws for a provider answer or a network failure; throws only for an input the controller should have refused. */
export async function probeAIKey(input: AIKeyProbeInput, fetchImpl: typeof fetch = fetch): Promise<AIKeyProbeResult> {
  const { url, init } = requestFor(input);
  let status: number;
  try {
    const res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(AI_KEY_PROBE_TIMEOUT_MS) });
    status = res.status;
    // The body is never read into a message; drain it so the socket is released.
    await res.arrayBuffer().catch(() => undefined);
  } catch (err) {
    const timedOut = (err as { name?: string })?.name === 'TimeoutError';
    return {
      ok: false,
      kind: 'unavailable',
      message: timedOut
        ? `The provider did not answer within ${AI_KEY_PROBE_TIMEOUT_MS / 1000}s. Try again shortly.`
        : 'The provider could not be reached. Try again shortly.',
    };
  }

  if (status >= 200 && status < 300) return { ok: true, model: input.model };
  if (status === 401 || status === 403 || (status === 400 && input.provider === 'google')) {
    return { ok: false, kind: 'invalid', status, message: 'The provider refused this key. Check that it is current and copied in full.' };
  }
  if (status === 404) {
    return { ok: false, kind: 'invalid', status, message: `The key was accepted, but it cannot use the model ${input.model}.` };
  }
  if (status === 429) {
    return { ok: false, kind: 'unavailable', status, message: 'The provider is throttling requests for this key. Try again shortly.' };
  }
  return { ok: false, kind: 'unavailable', status, message: `The provider answered with an error (HTTP ${status}). Try again shortly.` };
}
