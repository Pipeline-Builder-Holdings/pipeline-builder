// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * F5: the Help page follows a `#topic-…` link that arrives while it is ALREADY
 * mounted — an Ask citation clicked from the Help page itself, or a second
 * citation after the first. Next reports those as `hashChangeComplete` (same
 * path) or `routeChangeComplete` (query changed too); the page only read the
 * hash once, on mount, so the second link did nothing, and a search in
 * progress hid the topic it asked for.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import HelpPage from '../pages/dashboard/help';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
const handlers = new Map<string, (url: string) => void>();
const mockRouter = {
  isReady: true, pathname: '/dashboard/help', asPath: '/dashboard/help', query: {} as Record<string, string>,
  push: jest.fn<AnyFn>(), replace: jest.fn<AnyFn>(),
  events: {
    on: (name: string, fn: (url: string) => void) => { handlers.set(name, fn); },
    off: (name: string) => { handlers.delete(name); },
  },
};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());

const scrolled: Element[] = [];
beforeEach(() => {
  handlers.clear();
  scrolled.length = 0;
  mockRouter.query = {};
  window.history.replaceState(null, '', '/dashboard/help');
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
});

const search = () => screen.getByLabelText(/search the docs/i) as HTMLInputElement;
const topicButton = (title: string) => screen.getByRole('button', { name: new RegExp(title) });

async function renderHelp() {
  const result = render(<HelpPage />);
  await screen.findByText('Deploy & Operate');
  return result;
}

/** Simulate Next finishing a same-page navigation to `url`. */
async function navigate(event: 'hashChangeComplete' | 'routeChangeComplete', url: string) {
  window.history.replaceState(null, '', url);
  await act(async () => { handlers.get(event)?.(url); });
}

describe('Help page — a topic link while mounted', () => {
  it('hashChangeComplete clears the search, opens the topic and scrolls to it', async () => {
    await renderHelp();
    fireEvent.change(search(), { target: { value: 'compliance' } });
    await navigate('hashChangeComplete', '/dashboard/help#topic-authentication');

    expect(search().value).toBe('');
    expect(topicButton('Authentication & SSO')).toHaveAttribute('aria-expanded', 'true');
    expect(scrolled.at(-1)?.id).toBe('topic-authentication');
  });

  it('routeChangeComplete does the same', async () => {
    await renderHelp();
    await navigate('routeChangeComplete', '/dashboard/help#topic-authentication');
    expect(topicButton('Authentication & SSO')).toHaveAttribute('aria-expanded', 'true');
    expect(scrolled.at(-1)?.id).toBe('topic-authentication');
  });

  it('scrolls to the cited section when the topic has it, else to the topic', async () => {
    await renderHelp();
    await navigate('hashChangeComplete', '/dashboard/help#topic-authentication/passwords');
    // By id: the section element carries the citation's own `topic-<id>/<anchor>`.
    await waitFor(() => expect(scrolled.at(-1)?.id).toBe('topic-authentication/passwords'));

    await navigate('hashChangeComplete', '/dashboard/help#topic-authentication/no-such-section');
    // No such section: after the one-render retry, the topic itself.
    await waitFor(() => expect(scrolled.at(-1)?.id).toBe('topic-authentication'));
  });

  it('following the same link again scrolls again', async () => {
    await renderHelp();
    await navigate('hashChangeComplete', '/dashboard/help#topic-authentication');
    const n = scrolled.length;
    await navigate('hashChangeComplete', '/dashboard/help#topic-authentication');
    expect(scrolled.length).toBeGreaterThan(n);
  });

  it('a `?q=` that goes away clears the search', async () => {
    mockRouter.query = { q: 'compliance' };
    const { rerender } = render(<HelpPage />);
    expect((await screen.findAllByText(/matching section/i)).length).toBeGreaterThan(0);
    expect(search().value).toBe('compliance');
    mockRouter.query = {};
    rerender(<HelpPage />);
    expect(search().value).toBe('');
  });

  it("the page's own `?q=` write does not re-follow the hash and wipe the search", async () => {
    window.history.replaceState(null, '', '/dashboard/help#topic-authentication');
    const { rerender } = await renderHelp();
    fireEvent.change(search(), { target: { value: 'compliance' } });
    // The mirror effect wrote `?q=compliance` (keeping the hash); Next echoes it
    // back as a query change and a routeChangeComplete.
    expect(mockRouter.replace).toHaveBeenCalled();
    mockRouter.query = { q: 'compliance' };
    rerender(<HelpPage />);
    await navigate('routeChangeComplete', '/dashboard/help?q=compliance#topic-authentication');
    expect(search().value).toBe('compliance');
  });

  it('a malformed `#topic-…` escape is ignored instead of crashing the page', async () => {
    await renderHelp();
    await navigate('hashChangeComplete', '/dashboard/help#topic-%E0%A4%A');
    expect(search()).toBeInTheDocument();
  });
});
