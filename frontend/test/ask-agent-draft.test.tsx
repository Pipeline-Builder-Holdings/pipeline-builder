// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Platform model" as the default AI provider in the create dialogs:
 *  - useAIProviders puts the single "Platform model" entry first, selected by
 *    default while available; while the Ask agent serves the same Platform
 *    model and answers its availability check the entry routes through the
 *    agent, with composite provider|model ids; otherwise straight to the
 *    service's own Platform model.
 *  - streamAgentDraft adapts an agent turn to the generation-tab event stream:
 *    the matching proposal becomes `done`, a repo analysis becomes `analyzed`,
 *    and a turn with no usable draft becomes an `error` quoting the agent.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { renderHook, waitFor } from '@testing-library/react';
import { useAIProviders } from '../src/hooks/useAIProviders';
import { streamAgentDraft } from '../src/lib/ask-agent-draft';
import { at } from './helpers/at';
import { platformAvailable, platformDisabled } from './helpers/aiProviderFixtures';

const askAgentStream = jest.fn<AnyFn>();
const getAskProviders = jest.fn<AnyFn>();
const getOrgAIConfig = jest.fn<AnyFn>();
const getAskAvailability = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
    getAskProviders: (...a: unknown[]) => getAskProviders(...a),
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    getAskAvailability: (...a: unknown[]) => getAskAvailability(...a),
  },
}));

type Ev = { type: string; data?: unknown; message?: string; draftId?: string };
async function* gen(events: Ev[]) {
  for (const e of events) yield e;
}
async function collect(stream: AsyncGenerator<Ev>): Promise<Ev[]> {
  const out: Ev[] = [];
  for await (const e of stream) out.push(e);
  return out;
}

const SELF_HOSTED = [{ id: 'qwen2.5:7b', name: 'Qwen 2.5 7B' }];
const serverProviders = async () => platformAvailable('self-hosted', SELF_HOSTED);

describe('useAIProviders({ askAgent: true })', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getOrgAIConfig.mockResolvedValue({ data: { providers: {} } });
    getAskAvailability.mockResolvedValue({ data: { available: true } });
  });

  it('leads with the Platform model entry, routed via the agent serving it, and selects it by default', async () => {
    getAskProviders.mockResolvedValue(platformAvailable('self-hosted', SELF_HOSTED));
    const { result } = renderHook(() => useAIProviders(serverProviders, { askAgent: true }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The agent's Platform model is what is checked.
    expect(getAskAvailability).toHaveBeenCalledWith({ probe: true, provider: 'openai-compatible' });
    expect(result.current.providers[0]).toMatchObject({ id: 'ask-agent', name: 'Platform model', source: 'platform' });
    expect(result.current.selectedProvider).toBe('ask-agent');
    // Composite id keeps the real provider + a model id that itself contains ':'.
    expect(result.current.selectedModel).toBe('openai-compatible|qwen2.5:7b');
    expect(result.current.currentModels).toEqual([{ id: 'openai-compatible|qwen2.5:7b', name: 'Qwen 2.5 7B' }]);
    expect(result.current.currentSource).toBe('platform');
  });

  it('routes the Bedrock Platform model via the agent too (plugin on ec2 has no IMDS)', async () => {
    getAskProviders.mockResolvedValue(platformAvailable('bedrock'));
    const { result } = renderHook(() => useAIProviders(async () => platformAvailable('bedrock'), { askAgent: true }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(getAskAvailability).toHaveBeenCalledWith({ probe: true, provider: 'platform-bedrock' });
    expect(result.current.selectedProvider).toBe('ask-agent');
    expect(result.current.selectedModel).toBe('platform-bedrock|us.anthropic.claude-haiku-5-5');
  });

  it('does not probe when the agent has no Platform model, and goes straight to the service\'s', async () => {
    getAskProviders.mockResolvedValue(platformDisabled());
    const { result } = renderHook(() => useAIProviders(serverProviders, { askAgent: true }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.providers.some((p) => p.id === 'ask-agent')).toBe(false);
    expect(result.current.selectedProvider).toBe('openai-compatible');
    expect(getAskAvailability).not.toHaveBeenCalled();
  });

  it('falls back to the service\'s Platform model when the ask-agent service is unavailable', async () => {
    getAskProviders.mockRejectedValue(new Error('503'));
    const { result } = renderHook(() => useAIProviders(serverProviders, { askAgent: true }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.selectedProvider).toBe('openai-compatible');
    expect(getAskAvailability).not.toHaveBeenCalled();
  });

  it('does not query the ask-agent service unless asked to', async () => {
    const { result } = renderHook(() => useAIProviders(serverProviders));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(getAskProviders).not.toHaveBeenCalled();
  });
});

describe('streamAgentDraft', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('turns a pipeline proposal into done, passing the real provider/model', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'tool-call', data: { toolName: 'propose_pipeline' } },
      { type: 'proposal', data: { kind: 'pipeline', props: { project: 'app' }, description: 'd', keywords: ['node'] } },
      { type: 'done' },
    ]));
    const events = await collect(streamAgentDraft('pipeline', 'ci for a node app', 'amazon-bedrock|claude-sonnet'));

    expect(askAgentStream).toHaveBeenCalledWith(expect.stringContaining('ci for a node app'), { provider: 'amazon-bedrock', model: 'claude-sonnet' });
    expect(events).toEqual([
      { type: 'tool-call', data: { toolName: 'propose_pipeline' } },
      { type: 'done', data: { props: { project: 'app' }, description: 'd', keywords: ['node'] } },
    ]);
  });

  it('carries the proposal\'s draft id into done, so the tab reports its outcome under it', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: { kind: 'plugin', config: { name: 'x' }, dockerfile: 'FROM node' }, draftId: 'z'.repeat(32) } as Ev,
    ]));
    const events = await collect(streamAgentDraft('plugin', 'a build plugin', 'anthropic|claude'));
    expect(events).toEqual([{ type: 'done', data: { config: { name: 'x' }, dockerfile: 'FROM node', draftId: 'z'.repeat(32) } }]);
  });

  it('emits the repo analysis as analyzed before done, and forwards the repo token', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: { kind: 'pipeline', props: { project: 'app' }, analysis: { repo: 'app' } } },
    ]));
    const events = await collect(streamAgentDraft('pipeline-from-repo', 'https://github.com/o/app', 'anthropic|claude', { repoToken: 'ghp_x' }));

    expect(at(askAgentStream.mock.calls, 0)[1]).toEqual({ provider: 'anthropic', model: 'claude', repoToken: 'ghp_x' });
    expect(events.map((e) => e.type)).toEqual(['analyzed', 'done']);
    expect(at(events, 0).data).toEqual({ repo: 'app' });
  });

  it('turns a refused repository read into the coded error the Git URL tab asks "how should it be read?" from (QA 2026-12-07)', async () => {
    // The agent used to answer only in prose, so the tab never showed its read prompt.
    askAgentStream.mockReturnValue(gen([
      { type: 'tool-call', data: { toolName: 'propose_pipeline_from_repo' } },
      { type: 'proposal', data: { kind: 'pipeline', error: 'The repository is private or doesn\'t exist.', code: 'REPOSITORY_NOT_ACCESSIBLE', details: { storedToken: { available: true } } } },
      { type: 'token', data: 'The repository you provided is private…' },
      { type: 'done' },
    ]));
    const events = await collect(streamAgentDraft('pipeline-from-repo', 'https://github.com/o/private', 'openai-compatible|qwen'));
    expect(events).toEqual([
      { type: 'tool-call', data: { toolName: 'propose_pipeline_from_repo' } },
      { type: 'error', message: 'The repository is private or doesn\'t exist.', code: 'REPOSITORY_NOT_ACCESSIBLE', details: { storedToken: { available: true } } },
    ]);
  });

  it('forwards the person\'s read choice (stored token / connection, runner, region) out-of-band', async () => {
    askAgentStream.mockReturnValue(gen([{ type: 'proposal', data: { kind: 'pipeline', props: { project: 'app' } } }]));
    const arn = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc';
    await collect(streamAgentDraft('pipeline-from-repo', 'https://github.com/o/private', 'openai-compatible|qwen', { repoRead: 'connection', connectionArn: arn, runnerId: 'r1', region: 'us-east-1' }));
    expect(at(askAgentStream.mock.calls, 0)[1]).toEqual({ provider: 'openai-compatible', model: 'qwen', repoRead: 'connection', connectionArn: arn, runnerId: 'r1', region: 'us-east-1' });
  });

  it('ignores drafts of another kind and reports what the agent said instead', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: { kind: 'template', props: {} } },
      { type: 'token', data: 'I need to know which language you use.' },
      { type: 'done' },
    ]));
    const events = await collect(streamAgentDraft('plugin', 'a build plugin', 'anthropic|claude'));

    expect(events).toEqual([{ type: 'error', message: "The Ask agent didn't draft a plugin: I need to know which language you use." }]);
  });

  it('treats an incomplete plugin draft (failed delegated generation) as no draft', async () => {
    askAgentStream.mockReturnValue(gen([
      { type: 'proposal', data: { kind: 'plugin', config: { name: 'x' } } },
      { type: 'done' },
    ]));
    const events = await collect(streamAgentDraft('plugin', 'a build plugin', 'anthropic|claude'));
    expect(events).toEqual([{ type: 'error', message: "The Ask agent didn't draft a plugin — try rephrasing your request." }]);
  });
});
