// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask page context (Phase 4d) and the new tools' activity labels:
 *
 *  - each console route maps to its page, an entity id only where the route
 *    shows that entity and only when it is a UUID;
 *  - the panel sends the context of the page it is on AT SEND TIME, and none
 *    where no router is mounted or the page has no context;
 *  - the api client puts it in the body only when given;
 *  - every new read tool has its own "what I'm doing" label.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { ASK_PAGE_CONTEXTS } from '@pipeline-builder/api-core/ai-catalog';
import { askPageContext } from '../src/components/ask/page-context';
import { TOOL_ACTIVITY, toolActivity } from '../src/components/ask/tool-activity';
import { askApi } from '../src/lib/api/domains/ask';
import { AskPanel } from '../src/components/ask/AskPanel';

const PIPELINE_ID = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';

/** The router the panel sees; null = no Pages router mounted. */
let mockRouter: { pathname: string; query: Record<string, string | string[] | undefined> } | null = null;
jest.mock('next/compat/router', () => ({ __esModule: true, useRouter: () => mockRouter }));
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const askAgentStream = jest.fn<AnyFn>();
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { pipelines: () => {} } }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAskAvailability: async () => ({ success: true, data: { available: true } }),
    askAgentStream: (...a: unknown[]) => askAgentStream(...a),
    recordAiDraftOutcome: async () => ({ success: true }),
  },
}));

async function* gen(events: Array<{ type: string; data?: unknown }>) {
  for (const e of events) yield e;
}

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  mockAuthGuard({ can: () => true });
  mockRouter = null;
});

describe('askPageContext', () => {
  it.each([
    ['/dashboard/pipelines', {}, { page: 'pipeline' }],
    ['/dashboard/pipelines/[id]', { id: PIPELINE_ID }, { page: 'pipeline', entityId: PIPELINE_ID }],
    ['/dashboard/executions', {}, { page: 'pipeline-run' }],
    ['/dashboard/plugins', {}, { page: 'plugin' }],
    ['/dashboard/plugins', { tab: 'catalog' }, { page: 'plugin' }],
    ['/dashboard/plugins', { tab: 'installs' }, { page: 'installs' }],
    ['/dashboard/templates', {}, { page: 'template' }],
    ['/dashboard/compliance', {}, { page: 'compliance' }],
    ['/dashboard/settings', { tab: 'organization' }, { page: 'settings' }],
    ['/dashboard/settings/sso', {}, { page: 'settings' }],
    ['/dashboard/settings/incident-reporting', {}, { page: 'settings' }],
    ['/dashboard/usage', {}, { page: 'billing' }],
  ])('%s %j → %j', (pathname, query, expected) => {
    expect(askPageContext(pathname, query)).toEqual(expected);
  });

  it('covers every page the service accepts', () => {
    const routes: Array<[string, Record<string, string>]> = [
      ['/dashboard/pipelines', {}], ['/dashboard/executions', {}], ['/dashboard/plugins', {}], ['/dashboard/templates', {}],
      ['/dashboard/plugins', { tab: 'installs' }], ['/dashboard/compliance', {}], ['/dashboard/settings', {}], ['/dashboard/usage', {}],
    ];
    expect(new Set(routes.map(([p, q]) => askPageContext(p, q)?.page))).toEqual(new Set(ASK_PAGE_CONTEXTS));
  });

  it('sends no entity id that is not a UUID', () => {
    expect(askPageContext('/dashboard/pipelines/[id]', { id: '../admin' })).toEqual({ page: 'pipeline' });
    expect(askPageContext('/dashboard/pipelines/[id]', { id: [PIPELINE_ID, 'x'] })).toEqual({ page: 'pipeline', entityId: PIPELINE_ID });
    expect(askPageContext('/dashboard/pipelines/[id]', {})).toEqual({ page: 'pipeline' });
  });

  it('a page Ask has nothing to say about has no context', () => {
    for (const pathname of ['/dashboard', '/dashboard/members', '/dashboard/admin/billing', '/login', 'constructor']) {
      expect(askPageContext(pathname, {})).toBeUndefined();
    }
  });
});

describe('the panel sends the page it is on', () => {
  function ask(question: string) {
    fireEvent.change(screen.getByPlaceholderText(/Ask a question/i), { target: { value: question } });
    fireEvent.click(screen.getByLabelText('Send'));
  }
  const optsOf = (n: number) => askAgentStream.mock.calls[n]?.[1] as { context?: unknown };

  it('sends the pipeline being viewed, read at send time', async () => {
    mockRouter = { pathname: '/dashboard/pipelines/[id]', query: { id: PIPELINE_ID } };
    askAgentStream.mockImplementation(() => gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    const view = render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Ask a question');
    ask('why did this fail?');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(1));
    expect(optsOf(0).context).toEqual({ page: 'pipeline', entityId: PIPELINE_ID });
    await screen.findByText('ok');

    // The drawer stays open across navigation: the next question carries the NEW page.
    mockRouter = { pathname: '/dashboard/compliance', query: {} };
    view.rerender(<AskPanel onClose={jest.fn<AnyFn>()} />);
    ask('and this?');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    expect(optsOf(1).context).toEqual({ page: 'compliance' });
  });

  it('sends no context where no router is mounted or the page has none', async () => {
    askAgentStream.mockImplementation(() => gen([{ type: 'token', data: 'ok' }, { type: 'done' }]));
    const view = render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Ask a question');
    ask('hello');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(1));
    expect(optsOf(0)).not.toHaveProperty('context');
    await screen.findByText('ok');

    mockRouter = { pathname: '/dashboard/members', query: {} };
    view.rerender(<AskPanel onClose={jest.fn<AnyFn>()} />);
    ask('again');
    await waitFor(() => expect(askAgentStream).toHaveBeenCalledTimes(2));
    expect(optsOf(1)).not.toHaveProperty('context');
  });
});

describe('askAgentStream body', () => {
  async function bodyOf(opts: Parameters<ReturnType<typeof askApi>['askAgentStream']>[1]) {
    const streamRequest = jest.fn<AnyFn>(async function* () { /* no events */ });
    const api = askApi({ streamRequest } as never);
    for await (const _ of api.askAgentStream('q', opts)) { /* drain */ }
    return streamRequest.mock.calls[0]?.[1] as Record<string, unknown>;
  }

  it('carries the context when given, and no context key when not', async () => {
    expect(await bodyOf({ context: { page: 'pipeline', entityId: PIPELINE_ID } })).toEqual({ query: 'q', context: { page: 'pipeline', entityId: PIPELINE_ID } });
    expect(await bodyOf({})).toEqual({ query: 'q' });
  });
});

describe('the new read tools say what they are doing', () => {
  it.each([
    'list_plugins', 'inspect_plugin', 'compare_plugin_versions', 'inspect_pipeline_step', 'explain_capability',
    'explain_error', 'list_compliance_rules', 'my_requests', 'toolchain_releases', 'recent_changes', 'usage_spend',
  ])('%s has its own label', (tool) => {
    expect(Object.hasOwn(TOOL_ACTIVITY, tool)).toBe(true);
    expect(toolActivity(tool)).not.toBe('Looking into it…');
  });

  it('shows the label in the bubble while the tool runs', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    askAgentStream.mockImplementationOnce(async function* () {
      yield { type: 'tool-call', data: { toolName: 'inspect_plugin' } };
      await gate;
      yield { type: 'token', data: 'done reading' };
      yield { type: 'done' };
    });
    render(<AskPanel onClose={jest.fn<AnyFn>()} />);
    await screen.findByLabelText('Ask a question');
    fireEvent.change(screen.getByPlaceholderText(/Ask a question/i), { target: { value: 'what does trivy run?' } });
    fireEvent.click(screen.getByLabelText('Send'));
    expect(await screen.findByText('Reading the plugin…')).toBeInTheDocument();
    release();
    await screen.findByText('done reading');
  });
});
