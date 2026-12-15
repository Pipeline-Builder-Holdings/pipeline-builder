// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The single "Platform model" option in the three AI create surfaces (Git URL,
 * From prompt, plugin builder). It stands for the deployment's own model and is
 * the default while available (plan v4 §4b). Per surface:
 *  - the draft always goes straight to the service's Platform model
 *    (`platform-bedrock`) — never through the Ask agent, even when the agent
 *    lists the same Platform model;
 *  - outside its window → the option is listed but disabled with the window's
 *    message, and NOTHING is preselected (no fall-through to another provider).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { CLOSED_MESSAGE, platformAvailable, platformScheduledOff } from './helpers/aiProviderFixtures';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));

import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';
import PromptGenerateTab from '@/components/pipeline/PromptGenerateTab';
import AIPluginBuilderTab from '@/components/plugin/AIPluginBuilderTab';

const MODEL = 'us.anthropic.claude-haiku-5-5';

interface Surface {
  name: string;
  serverProviders: string;
  directStream: string;
  /** The direct stream's expected leading arguments (input, provider, model). */
  directArgs: (provider: string, model: string) => unknown[];
  mount: () => void;
  /** Fill the input and click Generate. */
  generate: () => Promise<void>;
}

const URL = 'https://github.com/acme/web';
const PROMPT = 'a node pipeline';

async function fillAndClick(label: string | RegExp, value: string, button: RegExp) {
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
  const btn = screen.getByRole('button', { name: button });
  await waitFor(() => expect(btn).toBeEnabled());
  fireEvent.click(btn);
}

const SURFACES: Surface[] = [
  {
    name: 'Git URL',
    serverProviders: 'getAIProviders',
    directStream: 'streamPipelineFromUrl',
    directArgs: (p, m) => [URL, p, m],
    mount: () => render(
      <CreatePipelineModal isOpen onClose={jest.fn<AnyFn>()} onSubmit={jest.fn<AnyFn>()} createLoading={false} createError={null} createSuccess={null} canPublish />,
    ),
    generate: () => fillAndClick('Git repository URL', URL, /Generate from URL/),
  },
  {
    name: 'From prompt',
    serverProviders: 'getAIProviders',
    directStream: 'streamPipelineFromPrompt',
    directArgs: (p, m) => [PROMPT, p, m],
    mount: () => render(<PromptGenerateTab />),
    generate: () => fillAndClick('Describe your pipeline', PROMPT, /Generate from prompt/),
  },
  {
    name: 'plugin builder',
    serverProviders: 'getPluginAIProviders',
    directStream: 'streamPluginGeneration',
    directArgs: (p, m) => [PROMPT, p, m],
    mount: () => render(<AIPluginBuilderTab canPublish onCreated={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />),
    generate: () => fillAndClick('Describe your plugin', PROMPT, /Generate Plugin/),
  },
];

beforeEach(() => {
  resetApiMock();
  mockAuthGuard({ can: () => true });
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
  apiFn('getAskProviders').mockResolvedValue(platformAvailable());
  apiFn('askAgentStream').mockImplementation(() => (async function* none() { /* no events */ })());
});

describe.each(SURFACES)('$name: the single "Platform model" option', (s) => {
  beforeEach(() => {
    apiFn(s.serverProviders).mockResolvedValue(platformAvailable());
  });

  it('is the first option and the default; no separate Ask agent / Amazon Bedrock platform entries', async () => {
    s.mount();
    const option = await screen.findByRole('option', { name: 'Platform model — default' });
    const select = screen.getByLabelText('Provider') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe((option as HTMLOptionElement).value));
    expect(select.options[0]).toBe(option);
    const providerOptions = within(select);
    expect(providerOptions.queryByRole('option', { name: /^Ask agent/ })).not.toBeInTheDocument();
    expect(providerOptions.getAllByRole('option', { name: /^Platform model/ })).toHaveLength(1);
    // The model list is the Platform model's, without a redundant provider suffix.
    expect(screen.getByRole('option', { name: 'Claude Haiku 5.5' })).toBeInTheDocument();
  });

  it('drafts straight on the service\'s Platform model, even when the Ask agent lists the same Platform model', async () => {
    s.mount();
    const option = await screen.findByRole('option', { name: 'Platform model — default' });
    await waitFor(() => expect(screen.getByLabelText('Provider')).toHaveValue((option as HTMLOptionElement).value));
    expect(screen.getByLabelText('Provider')).toHaveValue('platform-bedrock');
    expect(screen.getByText(/Runs on this platform's own model \(Amazon Bedrock · Claude Haiku 5\.5\) — no key needed\.$/)).toBeInTheDocument();
    await s.generate();
    await waitFor(() => expect(apiFn(s.directStream)).toHaveBeenCalledTimes(1));
    expect(at(apiFn(s.directStream).mock.calls, 0).slice(0, 3)).toEqual(s.directArgs('platform-bedrock', MODEL));
    expect(apiFn('askAgentStream')).not.toHaveBeenCalled();
    expect(apiFn('getAskProviders')).not.toHaveBeenCalled();
  });

  it('outside its window: listed but disabled with the window\'s message, and nothing preselected', async () => {
    apiFn(s.serverProviders).mockResolvedValue(platformScheduledOff());
    s.mount();
    const option = await screen.findByRole('option', { name: 'Platform model — unavailable' });
    expect(option).toBeDisabled();
    expect(screen.getByLabelText('Provider')).toHaveValue('');
    expect(screen.getByText(CLOSED_MESSAGE)).toBeInTheDocument();
  });
});
